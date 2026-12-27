// Raw RGB24 in and out, one frame per target clock tick. FFmpeg provides
// the clock, including VFR gaps, so no duration or timestamp is inferred here.
#include "rife.h"
#include "gpu.h"
#include <cstdio>
#include <cstdlib>
#include <cmath>
#include <future>
#include <deque>
#include <cstring>
#include <algorithm>
#include <chrono>
#ifdef _WIN32
#include <io.h>
#include <fcntl.h>
#endif

static bool write_frame(const ncnn::Mat& frame, size_t bytes) {
    return fwrite(frame.data, 1, bytes, stdout) == bytes;
}

// Measure frames *generated*, not the decoder clock or repeated input frames.
// Probe one more slot only when the consumer keeps up. Back off on pressure
// or when the probe doesn't buy throughput, then let the pipeline settle.
struct Load {
    using Clock = std::chrono::steady_clock;
    const int gpu;
    const size_t bytes;
    size_t depth;
    long long inferred = 0, last = 0;
    Clock::time_point start = Clock::now(), since = start;
    double blocked = 0, baseline = 0;
    int cooldown = 0;

    size_t limit() const {
        if (gpu < 0 || bytes > 3 * 1920 * 1080) return 1;
        const auto mb = ncnn::get_gpu_device(gpu)->get_heap_budget();
        if (!mb) return 2;
        const auto slot = 128 + bytes / 12000;
        return std::clamp<size_t>(mb / slot, 1, 4);
    }

    Load(int gpu, size_t bytes) : gpu(gpu), bytes(bytes), depth(std::min<size_t>(3, limit())) {}

    void sample(bool final = false) {
        auto now = Clock::now();
        double seconds = std::chrono::duration<double>(now - (final ? start : since)).count();
        if (!final && seconds < 1) return;
        auto count = inferred - (final ? 0 : last);
        double fps = seconds > 0 ? count / seconds : 0;
        if (!final && gpu >= 0) {
            const auto cap = limit();
            if (depth > cap || blocked > seconds * 0.25 || (baseline && count && fps < baseline * 1.03)) {
                depth = std::min(cap, std::max<size_t>(1, depth - 1));
                cooldown = 8;
                baseline = 0;
            } else if (count >= 3) {
                baseline = 0;
                if (cooldown) --cooldown;
                else if (depth < cap) { ++depth; baseline = fps; }
            } else baseline = 0;
        }
        fprintf(stderr, "FE_RIFE %lld %.4f %zu %d\n", inferred, fps, depth, gpu >= 0);
        since = now;
        last = inferred;
        blocked = 0;
    }
};

// Ignore low-level compression noise, but preserve small moving regions.
static int change(const ncnn::Mat& a, const ncnn::Mat& b, size_t bytes) {
    auto x = (const unsigned char*)a.data;
    auto y = (const unsigned char*)b.data;
    if (!memcmp(x, y, bytes)) return 0;
    size_t sum = 0, moving = 0;
    for (size_t i = 0; i < bytes; i += 3) {
        int d = std::abs(int(x[i]) - y[i]) + std::abs(int(x[i+1]) - y[i+1]) + std::abs(int(x[i+2]) - y[i+2]);
        sum += d;
        moving += d > 36;
    }
    if (sum > 54 * bytes) return 2; // hard cut
    return sum > bytes / 2 || moving > bytes / 3000;
}

int main(int argc, char** argv) {
    if (argc != 3) return 2;
    int w = atoi(argv[1]), h = atoi(argv[2]);
    if (w < 1 || h < 1 || w > 16384 || h > 16384) return 2;
#ifdef _WIN32
    _setmode(_fileno(stdin), _O_BINARY);
    _setmode(_fileno(stdout), _O_BINARY);
#endif
    int gpu = -1;
    if (!std::getenv("FRAMEEASE_RIFE_CPU") && ncnn::create_gpu_instance() == 0 && ncnn::get_gpu_count() > 0)
        gpu = ncnn::get_default_gpu_index();
#ifdef __APPLE__
    // Paravirtual Metal advertises Vulkan features that fail during inference.
    if (gpu >= 0 && std::strstr(ncnn::get_gpu_info(gpu).device_name(), "Paravirtual")) gpu = -1;
#endif
    fprintf(stderr, "RIFE device index %d (-1 = CPU)\n", gpu);
    RIFE model(gpu, false, false, false, gpu < 0 ? 4 : 1, false, true);
#ifdef _WIN32
    if (model.load(L"rife-v4.6")) return 3;
#else
    if (model.load("rife-v4.6")) return 3;
#endif
    fprintf(stderr, "RIFE model loaded\n");
    const size_t bytes = size_t(w) * h * 3;
    ncnn::Mat prev(w,h,size_t(3),3), next(w,h,size_t(3),3);
    if (fread(prev.data, 1, bytes, stdin) != bytes) return 4;
    // Keep a bounded number of GPU submissions in flight. Mat references keep both source
    // frames alive until inference completes. Only the main thread writes.
    struct Frame { ncnn::Mat original; std::future<ncnn::Mat> generated; };
    std::deque<Frame> queue;
    size_t pending = 0;
    Load load(gpu, bytes);
    auto drain = [&]() {
        auto& front = queue.front();
        const bool generated = front.generated.valid();
        auto frame = generated ? front.generated.get() : front.original;
        queue.pop_front();
        auto before = Load::Clock::now();
        if (frame.empty() || !write_frame(frame, bytes)) return false;
        load.blocked += std::chrono::duration<double>(Load::Clock::now() - before).count();
        load.inferred += generated;
        pending -= generated;
        load.sample();
        return true;
    };
    int gap = 1;
    long long frames = 0;
    for (;;) {
        size_t got = fread(next.data, 1, bytes, stdin);
        if (got != bytes) {
            if (got || ferror(stdin)) return 4;
            break;
        }
        int kind = change(prev, next, bytes);
        if (!kind && gap < 16) { ++gap; continue; }
        for (int i=0; i<gap; ++i) {
            bool interpolate = i && kind == 1 && gap < 16;
            // A copied frame consumes no inference slot. Keep the output ordered
            // without starving the GPU between two runs of interpolated frames.
            while (pending >= load.depth || queue.size() >= 2 * load.depth) if (!drain()) return 6;
            if (interpolate) {
                ++pending;
                auto policy = load.depth == 1 ? std::launch::deferred : std::launch::async;
                queue.push_back({{}, std::async(policy, [=, &model]() {
                    ncnn::Mat result(w,h,size_t(3),3);
                    if (model.process(prev, next, float(i)/gap, result)) return ncnn::Mat();
                    return result;
                })});
            } else if (queue.empty()) {
                if (!write_frame(prev, bytes)) return 6;
                load.sample();
            } else {
                queue.push_back({prev, {}});
            }
        }
        frames += gap;
        prev = next;
        next = ncnn::Mat(w,h,size_t(3),3);
        gap = 1;
    }
    while (!queue.empty()) if (!drain()) return 6;
    for (int i=0; i<gap; ++i) if (!write_frame(prev, bytes)) return 6;
    load.sample(true);
    fprintf(stderr, "RIFE v4.6: gpu=%d, frames=%lld, inferred=%lld\n",gpu,frames+gap,load.inferred);
    return fflush(stdout) ? 6 : 0;
}
