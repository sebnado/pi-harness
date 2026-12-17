"""Submit one isolated review through the paired Pi Delegate transport."""

import json
import sys
from pathlib import Path

root = Path.home() / ".pi-delegate"
sys.path.insert(0, str(root))

import transport


def main():
    config = json.loads((root / "client.json").read_text(encoding="utf-8"))
    body = json.load(sys.stdin.buffer)
    connection, _ = transport.connect(config)
    try:
        connection.sock.settimeout(120)
        connection.request(
            "POST",
            "/v1/chat/completions",
            json.dumps(body),
            {
                "Authorization": "Bearer " + config["token"],
                "Content-Type": "application/json",
            },
        )
        response = connection.getresponse()
        if response.status != 200:
            return {"status": response.status}
        answer = json.load(response)["choices"][0]
        if answer["finish_reason"] != "stop":
            raise ValueError("Incomplete review")
        return {"result": json.loads(answer["message"]["content"])}
    finally:
        connection.close()


if __name__ == "__main__":
    print(json.dumps(main()))
