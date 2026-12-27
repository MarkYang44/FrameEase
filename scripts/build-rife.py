"""Build the streaming worker next to bundled FFmpeg. Python is build-only."""
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from pathlib import Path
from subprocess import run
import json
import os
import shutil
import sys
import zipfile

root = Path(__file__).resolve().parents[1]
native = root / "native/rife"
out = root / "src-tauri/resources/ffmpeg/rife"
build = root / "target/rife"
src = build / "src"
model = out / "rife-v4.6"
for folder in (build, src, model):
    folder.mkdir(parents=True, exist_ok=True)
os.chdir(build)
upstream = "https://raw.githubusercontent.com/nihui/rife-ncnn-vulkan/20221029"


def fetch(path, url, digest):
    if path.is_file() and sha256(path.read_bytes()).hexdigest() == digest:
        return
    tmp = path.with_suffix(path.suffix + ".download")
    run(["curl", "--fail", "--location", "--silent", "--show-error", "--retry", "3", url, "-o", tmp], check=True)
    if sha256(tmp.read_bytes()).hexdigest() != digest:
        raise ValueError(f"SHA256 mismatch: {url}")
    tmp.replace(path)


def source(item):
    name, digest = item
    path = src / name
    fetch(path, f"{upstream}/src/{name}", digest)
    if path.suffix == ".comp":
        data = path.read_bytes()
        payload = ",".join(map(str, data[data.index(b"#version"):]))
        (src / (name + ".hex.h")).write_text(f"static const char {path.stem}_comp_data[] = {{{payload}}};\n")


with ThreadPoolExecutor(6) as pool:
    list(pool.map(source, json.loads((native / "sources.json").read_text(encoding="utf-8")).items()))
for name, digest in {
    "flownet.bin": "f334ed2260149ce0188a6dcf049844e8b0cdd912e01cbcfb63553157d2508958",
    "flownet.param": "724569596bcd1e7b9fa50455c604777ebed99746d2ef40aa86e31b5725f1053c",
}.items():
    fetch(model / name, f"{upstream}/models/rife-v4.6/{name}", digest)

# Keep the upstream files intact. Fail closed on load / inference errors
# instead of piping uninitialised frames to the encoder.
rife = (src / "rife.cpp").read_text(encoding="utf-8")
for call in ["net.load_param(fp)", "net.load_model(fp)", "net.load_param(parampath)",
             "net.load_model(modelpath)", "cmd.submit_and_wait()",
             'ex.extract("out0", out_gpu_padded, cmd)', 'ex.extract("out0", out_padded)']:
    rife = rife.replace(call + ";", "if (" + call + " != 0) exit(7);")
# Recent ncnn versions dereference the device in set_vulkan_device.
# The CPU route has no device and must leave the network defaults intact.
for network in ("flownet", "contextnet", "fusionnet"):
    setter = f"{network}.set_vulkan_device(vkdev);"
    if rife.count(setter) != 1:
        raise ValueError(f"Unexpected device setup for {network}")
    rife = rife.replace(setter, "if (vkdev) " + setter)
rife = rife.replace('L"%s/%s.', 'L"%ls/%ls.')
rife = rife.replace("if (!fp)\n        {", "if (!fp)\n        {\n            perror(\"RIFE model\"); exit(7);")
Path("inference.cpp").write_text(rife, encoding="utf-8")
shutil.copytree(native / "licenses", out / "licenses", dirs_exist_ok=True)
ncnn = "https://github.com/Tencent/ncnn/releases/download"
if sys.platform == "darwin":
    fetch(Path("mac.zip"), f"{ncnn}/20221128/ncnn-20221128-macos-vulkan.zip",
          "a4a3368d811667b49256bc850b4a1fc86dfaac201e64ddbaac12c8bb236a1681")
    fetch(Path("mvk.tar"), "https://github.com/KhronosGroup/MoltenVK/releases/download/v1.4.2/MoltenVK-macos.tar",
          "f95765a6229cb7b915990a2890ce12ebe36a730b021545d3d52ae69ce4c4024e")
    run(["unzip", "-oq", "mac.zip"], check=True)
    run(["tar", "xf", "mvk.tar"], check=True)
    frameworks = ["Foundation", "Accelerate", "Metal", "QuartzCore", "AppKit", "CoreGraphics", "IOKit", "IOSurface", "CoreVideo"]
    exe = out / "frameease-rife"
    run(["clang++", "-std=c++17", "-O3", "-fno-rtti", "-Wl,-dead_strip", "-Wno-deprecated-declarations",
         "-I", "ncnn.framework/Headers/ncnn", "-I", "src", "-I", "MoltenVK/MoltenVK/include",
         native / "stream.cpp", "inference.cpp", "src/warp.cpp",
         "ncnn.framework/ncnn", "glslang.framework/glslang", "openmp.framework/openmp",
         "MoltenVK/MoltenVK/static/MoltenVK.xcframework/macos-arm64_x86_64/libMoltenVK.a",
         *[arg for name in frameworks for arg in ("-framework", name)], "-o", exe], check=True)
    run(["strip", "-x", exe], check=True)
    run(["codesign", "--force", "-s", "-", exe], check=True)
elif sys.platform == "win32":
    # Use x64 Native Tools for VS 2022. This version of ncnn dynamically loads Vulkan.
    fetch(Path("win.zip"), f"{ncnn}/20261020/ncnn-20261020-windows-vs2022.zip",
          "ef9fe4463e5db0f41484ad25e91686e709b91e400858639aed631c280dfa91d4")
    sdk = Path("ncnn-20261020-windows-vs2022/x64")
    with zipfile.ZipFile("win.zip") as archive:
        archive.extractall(members=[p for p in archive.namelist() if p.startswith(sdk.as_posix() + "/")])
    # ncnn no longer exposes the pack8 option.
    Path("warp.cpp").write_text((src / "warp.cpp").read_text(encoding="utf-8").replace("opt.use_shader_pack8", "false"))
    exe = out / "frameease-rife.exe"
    run(["cl", "/nologo", "/std:c++17", "/O2", "/MD", "/EHsc", "/utf-8", "/openmp", "/DNOMINMAX", "/I", sdk / "include/ncnn",
         "/I", "src", native / "stream.cpp", "inference.cpp", "warp.cpp", *sorted((sdk / "lib").glob("*.lib")),
         "/link", "/OPT:REF", "/OPT:ICF", "/OUT:" + str(exe)], check=True)
    redist = Path(os.environ["VCToolsRedistDir"]) / "x64"
    # The VC toolset number changes with the runner. Include only the worker's imports.
    for name in ("msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll", "vcomp140.dll"):
        dll = next(redist.glob(f"Microsoft.VC*.*/{name}"), None)
        if not dll:
            raise FileNotFoundError(f"Missing {name} under {redist}")
        shutil.copy2(dll, out)
else:
    raise SystemExit("RIFE packaging supports macOS and Windows")
print(exe)
