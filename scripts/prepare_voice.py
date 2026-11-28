"""Cache the multilingual tiny model locally with verified file contents."""

import hashlib
import subprocess
from pathlib import Path

DEST = Path(__file__).resolve().parents[1] / ".runtime/whisper-tiny"
FILES = {
    "config.json": "a73a28cdfe1c43ccc7202fa333d1f89c202477271407ae9a7f19afa52039cac8",
    "model.bin": "dcb76c6586fc06cbdac6dd21f14cfd129cc4cdd9dce19bf4ffa62e59cbe6e6d1",
    "tokenizer.json": "fb7b63191e9bb045082c79fd742a3106a12c99513ab30df4a0d47fa6cb6fd0ab",
    "vocabulary.txt": "34ce3fe1c5041027b3f8d42912270993f986dbc4bb34cf27f951e34a1e453913",
}


def valid(path, digest):
    return path.is_file() and hashlib.sha256(path.read_bytes()).hexdigest() == digest


if __name__ == "__main__":
    DEST.mkdir(exist_ok=True, parents=True)
    for filename, digest in FILES.items():
        dest = DEST / filename
        if valid(dest, digest):
            continue
        tmp = dest.with_suffix(".part")
        for prefix in (
            "https://huggingface.co/Systran/faster-whisper-tiny/resolve/main/",
            "https://modelscope.cn/models/Systran/faster-whisper-tiny/resolve/master/",
        ):
            result = subprocess.run(
                [
                    "curl",
                    "-fsSL",
                    "--retry",
                    "2",
                    "--connect-timeout",
                    "12",
                    "--max-time",
                    "240",
                    prefix + filename,
                    "-o",
                    str(tmp),
                ]
            )
            if result.returncode == 0 and valid(tmp, digest):
                tmp.replace(dest)
                break
        else:
            raise SystemExit("Cannot verify model file: " + filename)
    print("Verified multilingual tiny ASR files.")
