"""HTTP API for programs on the device. The console reaches it through "api" commands.

It runs commands without a login, so it listens on this device only, and only after
DPF_API_PORT or DPF_API_HOST is set or the console sends an "api" command.
"""

from __future__ import annotations

import os
import subprocess
import threading
import time
from typing import Any, Optional

import psutil
import uvicorn
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from . import __version__, settings, system
from .executor import CommandExecutor, registry

app = FastAPI(
    title="DontPortForward agent",
    description="Status, commands, files and processes on this device",
    version=__version__,
)

LOCAL_HOSTS = ("127.0.0.1", "localhost", "::1")


_server: Optional[uvicorn.Server] = None
_starting = threading.Lock()


@app.middleware("http")
async def refuse_websites(request: Request, call_next: Any) -> Any:
    """Browsers name the website that sends a request. Programs on this device do not."""
    if "origin" in request.headers or request.headers.get("sec-fetch-site", "none") != "none":
        return JSONResponse({"detail": "Websites cannot use this API."}, status_code=403)
    return await call_next(request)


def ensure_running(timeout: float = 15) -> str:
    """Start the API if needed and return its address."""
    start()
    deadline = time.monotonic() + timeout
    while not (_server and _server.started):
        if time.monotonic() > deadline:
            raise RuntimeError("The local API did not start.")
        time.sleep(0.05)
    return f"http://127.0.0.1:{settings.api_address()[1]}"


def start() -> None:
    global _server
    with _starting:
        if _server:
            return
        host, port = settings.api_address()
        _server = uvicorn.Server(uvicorn.Config(app, host=host, port=port, log_level="error"))
        threading.Thread(target=_serve, args=(_server,), name="api", daemon=True).start()


def _serve(server: uvicorn.Server) -> None:
    host, port = settings.api_address()
    if host in LOCAL_HOSTS:
        # A website can point its own domain at 127.0.0.1. Refuse requests that name another host.
        app.add_middleware(TrustedHostMiddleware, allowed_hosts=["localhost", "127.0.0.1"])
    else:
        print(f"Warning: the local API runs commands without a login, and {host} exposes it to the network.")
    try:
        server.run()
    except (Exception, SystemExit) as e:
        print(f"Local API is not available on {host}:{port}: {type(e).__name__} {e}")


class CommandRequest(BaseModel):
    command: str
    cwd: Optional[str] = None


class FileReadRequest(BaseModel):
    path: str


class FileWriteRequest(BaseModel):
    path: str
    content: str


@app.exception_handler(OSError)
def os_error(_request: Any, error: OSError) -> JSONResponse:
    status = {FileNotFoundError: 404, PermissionError: 403}.get(type(error), 500)
    return JSONResponse({"detail": str(error)}, status_code=status)


@app.get("/status")
def get_status() -> dict[str, Any]:
    return system.status()


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/exec")
def execute_command(request: CommandRequest) -> dict[str, Any]:
    result = subprocess.run(
        request.command,
        shell=True,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        errors="replace",
        cwd=request.cwd or settings.AGENT_DIR,
    )
    return {"stdout": result.stdout, "stderr": result.stderr, "returncode": result.returncode}


@app.get("/files/list")
def list_files(path: str = ".") -> dict[str, Any]:
    folder = os.path.abspath(path)
    files = []
    with os.scandir(folder) as entries:
        for entry in entries:
            try:
                stat = entry.stat()
                files.append(
                    {"name": entry.name, "is_dir": entry.is_dir(), "size": stat.st_size, "mtime": stat.st_mtime}
                )
            except OSError:
                continue  # Deleted while listing, or a broken link.
    return {"files": files, "path": folder}


@app.post("/files/read")
def read_file(request: FileReadRequest) -> dict[str, str]:
    path = os.path.abspath(request.path)
    if os.path.isdir(path):
        raise HTTPException(status_code=400, detail="Not a file")
    with open(path, encoding="utf-8", errors="replace") as f:
        return {"content": f.read(), "path": path}


@app.post("/files/write")
def write_file(request: FileWriteRequest) -> dict[str, str]:
    path = os.path.abspath(request.path)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(request.content)
    return {"status": "success", "path": path}


@app.get("/processes")
def list_processes() -> dict[str, Any]:
    """The agent user's processes, busiest first."""
    user = psutil.Process().username()
    fields = ["pid", "name", "username", "status", "cpu_percent", "memory_percent"]
    processes = [p.info for p in psutil.process_iter(fields) if p.info["username"] == user]
    processes.sort(key=lambda p: p["cpu_percent"] or 0, reverse=True)
    return {"processes": processes}


@app.delete("/processes/{pid}")
def kill_process(pid: int) -> dict[str, Any]:
    try:
        psutil.Process(pid).kill()
    except psutil.NoSuchProcess:
        raise HTTPException(status_code=404, detail="Process not found") from None
    except psutil.AccessDenied:
        raise HTTPException(status_code=403, detail="Not allowed to stop this process") from None
    return {"status": "success", "pid": pid}


def _command(cmd_id: str) -> CommandExecutor:
    if cmd_id not in registry:
        raise HTTPException(status_code=404, detail="Command not found or no longer available")
    return registry[cmd_id]


def _output(executor: CommandExecutor, seconds: Optional[int] = None) -> dict[str, Any]:
    return {
        "cmd_id": executor.cmd_id,
        "output": executor.stdout.text(seconds),
        "error": executor.stderr.text(seconds),
        "status": "active" if executor.running else "completed",
    }


@app.get("/commands/{cmd_id}/output")
def get_command_output(cmd_id: str, seconds: int = Query(60, ge=1, le=3600)) -> dict[str, Any]:
    """Output from the last few seconds. Kept in memory for five minutes after a command ends."""
    return {**_output(_command(cmd_id), seconds), "seconds": seconds}


@app.get("/commands/{cmd_id}/output/all")
def get_all_command_output(cmd_id: str) -> dict[str, Any]:
    return _output(_command(cmd_id))
