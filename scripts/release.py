"""Build the desktop download from an explicit list of runtime files."""

import hashlib
import json
from pathlib import Path
from zipfile import ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
BRIDGE = ROOT / "bridge"
QR = BRIDGE / "node_modules/qrcode-terminal"
OUT = ROOT / "dist"
ASSET = OUT / "meme-mixer-bridge.zip"


def main():
    lock = json.loads((BRIDGE / "package-lock.json").read_text())
    version = lock["packages"]["node_modules/qrcode-terminal"]["version"]
    if not (QR / "package.json").is_file() or json.loads((QR / "package.json").read_text())["version"] != version:
        raise SystemExit("Run npm ci --prefix bridge --ignore-scripts before packaging.")

    files = [ROOT / "README.md", ROOT / "THIRD_PARTY_NOTICES.md"]
    files += [BRIDGE / name for name in (
        "agents.mjs", "codex-image.mjs", "codex-models.mjs", "image-data.mjs",
        "local-generator.mjs", "pair.mjs", "queue.mjs", "server.mjs",
        "package.json", "package-lock.json",
    )]
    files += [QR / name for name in ("package.json", "LICENSE", "lib/main.js", "bin/qrcode-terminal.js")]
    files += sorted((QR / "vendor/QRCode").glob("*.js"))
    if QR / "vendor/QRCode/index.js" not in files:
        raise SystemExit("Missing QR encoder")

    OUT.mkdir(exist_ok=True)
    # Fixed timestamps and permissions keep checksums stable across builds.
    with ZipFile(ASSET, "w") as archive:
        for path in files:
            if path.is_symlink() or not path.resolve().is_relative_to(ROOT):
                raise ValueError(f"Refusing to bundle {path.name}")
            info = ZipInfo(path.relative_to(ROOT).as_posix())
            info.create_system = 3
            info.external_attr = (0o100755 if path.name == "qrcode-terminal.js" else 0o100644) << 16
            archive.writestr(info, path.read_bytes())
    digest = hashlib.sha256(ASSET.read_bytes()).hexdigest()
    checksum = f"{digest}  {ASSET.name}\n"
    (OUT / "SHA256SUMS").write_bytes(checksum.encode("ascii"))
    print(checksum, end="")


if __name__ == "__main__":
    main()
