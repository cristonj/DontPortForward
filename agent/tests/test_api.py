import http.client
import json
import os
import socket
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import mock

from dpf import api


class ApiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            cls.port = s.getsockname()[1]
        with mock.patch.dict(os.environ, {"DPF_API_PORT": str(cls.port)}):
            api.ensure_running()
            api.ensure_running()  # A second request must not start a second server.

    @classmethod
    def call(cls, method, path, body=None, host="127.0.0.1", **headers):
        connection = http.client.HTTPConnection("127.0.0.1", cls.port, timeout=10)
        try:
            headers = {"Host": host, "Content-Type": "application/json", **headers}
            connection.request(method, path, json.dumps(body) if body else None, headers)
            response = connection.getresponse()
            text = response.read()
            return response.status, json.loads(text) if text.startswith(b"{") else text
        finally:
            connection.close()

    def test_health(self):
        self.assertEqual(self.call("GET", "/health"), (200, {"status": "ok"}))

    def test_rejects_other_host_names(self):
        self.assertEqual(self.call("GET", "/health", host="evil.example")[0], 400)

    def test_rejects_websites(self):
        self.assertEqual(self.call("GET", "/health", Origin="https://evil.example")[0], 403)
        self.assertEqual(self.call("GET", "/health", **{"Sec-Fetch-Site": "cross-site"})[0], 403)

    def test_listens_on_this_device_only(self):
        address = socket.gethostbyname(socket.gethostname())
        if address.startswith("127."):
            self.skipTest("No other address")
        with self.assertRaises(OSError):
            socket.create_connection((address, self.port), timeout=1).close()

    def test_status(self):
        status, data = self.call("GET", "/status")
        self.assertEqual(status, 200)
        self.assertLessEqual({"hostname", "platform", "ip", "stats", "git"}, set(data))

    def test_files(self):
        with TemporaryDirectory() as folder:
            path = str(Path(folder, "sub", "note.txt"))
            self.assertEqual(self.call("POST", "/files/write", {"path": path, "content": "héllo"})[0], 200)
            self.assertEqual(self.call("POST", "/files/read", {"path": path})[1]["content"], "héllo")
            self.assertEqual(self.call("POST", "/files/read", {"path": folder})[0], 400)
            self.assertEqual(self.call("POST", "/files/read", {"path": path + ".missing"})[0], 404)
            self.assertEqual(self.call("GET", "/files/list?path=/does/not/exist")[0], 404)

    def test_exec(self):
        data = self.call("POST", "/exec", {"command": "echo hi"})[1]
        self.assertEqual((data["stdout"].strip(), data["returncode"]), ("hi", 0))

    def test_unknown_command_and_process(self):
        self.assertEqual(self.call("GET", "/commands/nope/output")[0], 404)
        self.assertEqual(self.call("DELETE", "/processes/99999999")[0], 404)
        self.assertEqual(self.call("GET", "/processes")[0], 200)


if __name__ == "__main__":
    unittest.main()
