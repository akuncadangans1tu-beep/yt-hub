"""Run one yt-dlp operation and communicate with Node over NDJSON.

The Node server owns job directories and process lifetimes. This file only reads
one JSON request from stdin and writes JSON events to stdout.
"""

from __future__ import annotations

import json
import mimetypes
import os
from pathlib import Path
import shutil
import sys
import traceback
from typing import Any

import yt_dlp


def emit(event: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(event, ensure_ascii=False, default=str) + "\n")
    sys.stdout.flush()


def clean_info(info: dict[str, Any]) -> dict[str, Any]:
    """Keep presentation metadata, never stream URLs or extractor secrets."""
    formats = []
    for item in info.get("formats") or []:
        formats.append(
            {
                key: item.get(key)
                for key in (
                    "format_id",
                    "format_note",
                    "ext",
                    "width",
                    "height",
                    "fps",
                    "vcodec",
                    "acodec",
                    "filesize",
                    "filesize_approx",
                    "tbr",
                    "protocol",
                )
                if item.get(key) is not None
            }
        )
    thumbnails = [
        {key: item.get(key) for key in ("url", "width", "height", "preference") if item.get(key) is not None}
        for item in (info.get("thumbnails") or [])
    ]
    return {
        "id": info.get("id"),
        "title": info.get("title") or "Untitled video",
        "webpage_url": info.get("webpage_url") or info.get("original_url"),
        "uploader": info.get("uploader") or info.get("channel"),
        "channel": info.get("channel"),
        "duration": info.get("duration"),
        "thumbnail": info.get("thumbnail") or (thumbnails[-1].get("url") if thumbnails else None),
        "thumbnails": thumbnails[-12:],
        "description": (info.get("description") or "")[:5000],
        "upload_date": info.get("upload_date"),
        "timestamp": info.get("timestamp"),
        "view_count": info.get("view_count"),
        "age_limit": info.get("age_limit"),
        "formats": formats,
        "_type": info.get("_type"),
    }


def ffmpeg_path() -> str | None:
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return shutil.which("ffmpeg")


def format_selector(request: dict[str, Any]) -> str:
    if request.get("kind") == "audio":
        return "bestaudio[ext=m4a]/bestaudio/best"
    quality = str(request.get("quality") or "best")
    if quality.isdigit() and int(quality) > 0:
        # Best keeps one muxed file when possible. This avoids making ffmpeg a
        # hard requirement for the basic video workflow.
        return f"best[ext=mp4][height<={int(quality)}]/best[height<={int(quality)}]/best"
    return "best[ext=mp4]/best"


def make_logger() -> "Logger":
    return Logger()


class Logger:
    def debug(self, message: str) -> None:
        emit({"type": "log", "stream": "stdout", "line": str(message)})

    def warning(self, message: str) -> None:
        emit({"type": "log", "stream": "stderr", "line": str(message)})

    def error(self, message: str) -> None:
        emit({"type": "log", "stream": "stderr", "line": str(message)})


def progress_hook(event: dict[str, Any]) -> None:
    status = event.get("status")
    if status == "downloading":
        emit(
            {
                "type": "progress",
                "status": "downloading",
                "downloadedBytes": event.get("downloaded_bytes"),
                "totalBytes": event.get("total_bytes") or event.get("total_bytes_estimate"),
                "speed": event.get("speed"),
                "eta": event.get("eta"),
                "filename": event.get("filename"),
            }
        )
    elif status in {"finished", "error"}:
        emit(
            {
                "type": "progress",
                "status": status,
                "downloadedBytes": event.get("downloaded_bytes"),
                "totalBytes": event.get("total_bytes") or event.get("total_bytes_estimate"),
                "filename": event.get("filename"),
            }
        )


def postprocessor_hook(event: dict[str, Any]) -> None:
    emit(
        {
            "type": "postprocessor",
            "status": event.get("status"),
            "postprocessor": event.get("postprocessor"),
            "filename": event.get("outtmpl") or event.get("info_dict", {}).get("filepath"),
        }
    )


def output_files(output_dir: Path) -> list[dict[str, Any]]:
    files = []
    for path in output_dir.rglob("*"):
        if not path.is_file():
            continue
        stat = path.stat()
        relative = path.relative_to(output_dir).as_posix()
        files.append(
            {
                "name": path.name,
                "path": relative,
                "size": stat.st_size,
                "mimeType": mimetypes.guess_type(path.name)[0] or "application/octet-stream",
                "modifiedAt": stat.st_mtime,
            }
        )
    files.sort(key=lambda item: item["modifiedAt"], reverse=True)
    for index, item in enumerate(files):
        item.pop("modifiedAt", None)
        item["primary"] = index == 0
    return files


def run(request: dict[str, Any]) -> None:
    url = str(request.get("url") or "").strip()
    if not url.startswith(("https://", "http://")):
        raise ValueError("Gunakan URL yang diawali http:// atau https://")
    output_dir = Path(request["outputDir"]).resolve()
    output_dir.mkdir(parents=True, exist_ok=True)

    ffmpeg = ffmpeg_path()
    options: dict[str, Any] = {
        "noplaylist": True,
        "quiet": True,
        "no_warnings": True,
        "logger": make_logger(),
        "progress_hooks": [progress_hook],
        "postprocessor_hooks": [postprocessor_hook],
        "outtmpl": str(output_dir / "%(title).120B.%(ext)s"),
        "restrictfilenames": False,
        "retries": 3,
        "socket_timeout": 30,
        "format": format_selector(request),
        "merge_output_format": "mp4",
    }
    if ffmpeg:
        options["ffmpeg_location"] = ffmpeg

    if request.get("kind") == "audio":
        audio_format = request.get("audioFormat") or "m4a"
        if audio_format in {"m4a", "mp3"} and ffmpeg:
            options["postprocessors"] = [
                {
                    "key": "FFmpegExtractAudio",
                    "preferredcodec": audio_format,
                    "preferredquality": "192",
                }
            ]

    with yt_dlp.YoutubeDL(options) as ydl:
        info = ydl.extract_info(url, download=False)
        if request.get("op") == "info":
            emit({"type": "result", "info": clean_info(info)})
            return

        emit({"type": "stage", "stage": "download"})
        ydl.process_info(info)
        files = output_files(output_dir)
        if not files:
            raise RuntimeError("yt-dlp selesai tetapi tidak menemukan file hasil unduhan")
        emit({"type": "result", "files": files, "info": clean_info(info)})


def main() -> None:
    try:
        request = json.load(sys.stdin)
        if not isinstance(request, dict):
            raise ValueError("Request harus berupa JSON object")
        run(request)
    except Exception as error:  # The Node API turns this event into a useful UI error.
        emit(
            {
                "type": "error",
                "message": str(error) or error.__class__.__name__,
                "traceback": traceback.format_exc(),
            }
        )
        raise SystemExit(1)


if __name__ == "__main__":
    main()
