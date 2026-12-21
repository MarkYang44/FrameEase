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
#ifdef _WIN32
#include <io.h>
#include <fcntl.h>
#endif

static bool write_frame(const ncnn::Mat& frame, size_t bytes) {
    return fwrite(frame.data, 1, bytes, stdout) == bytes;
}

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
    std::deque<std::future<ncnn::Mat>> queue;
    auto drain = [&]() {
        auto frame = queue.front().get();
        queue.pop_front();
        return !frame.empty() && write_frame(frame, bytes);
    };
    int gap = 1;
    long long frames = 0, inferred = 0;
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
            const size_t depth = gpu < 0 || bytes > 3 * 1920 * 1080 ? 1 : 4;
            if (queue.size() == depth && !drain()) return 6;
            if (interpolate) {
                queue.emplace_back(std::async(depth == 1 ? std::launch::deferred : std::launch::async, [=, &model]() {
                    ncnn::Mat result(w,h,size_t(3),3);
                    if (model.process(prev, next, float(i)/gap, result)) return ncnn::Mat();
                    return result;
                }));
                ++inferred;
            } else {
                queue.emplace_back(std::async(std::launch::deferred, [prev]() { return prev; }));
            }
        }
        frames += gap;
        prev = next;
        next = ncnn::Mat(w,h,size_t(3),3);
        gap = 1;
    }
    while (!queue.empty()) if (!drain()) return 6;
    for (int i=0; i<gap; ++i) if (!write_frame(prev, bytes)) return 6;
    fprintf(stderr, "RIFE v4.6: gpu=%d, frames=%lld, inferred=%lld\n",gpu,frames+gap,inferred);
    return fflush(stdout) ? 6 : 0;
}
