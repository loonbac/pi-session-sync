import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { forwardControl, ControlError } from "../src/sync/forward.js";

function tempSocketPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-sync-test-"));
  return path.join(dir, "control.sock");
}

function cleanupSocket(sockPath: string): void {
  try {
    if (fs.existsSync(sockPath)) fs.unlinkSync(sockPath);
    const dir = path.dirname(sockPath);
    if (fs.existsSync(dir)) fs.rmdirSync(dir);
  } catch {}
}

test("forwardControl: success on real Unix socket", async () => {
  const sockPath = tempSocketPath();
  const server = net.createServer((socket) => {
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      if (buffer.includes("\n")) {
        const frame = JSON.parse(buffer.split("\n")[0]);
        const response = {
          version: 1,
          kind: "control-result",
          id: frame.id,
          ok: true
        };
        socket.write(`${JSON.stringify(response)}\n`);
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(sockPath, resolve));

  try {
    const result = await forwardControl(sockPath, "abort");
    assert.equal(result.ok, true);
    assert.ok(typeof result.id === "string" && result.id.length > 0);
  } finally {
    server.close();
    cleanupSocket(sockPath);
  }
});

test("forwardControl: timeout when server does not reply", async () => {
  const sockPath = tempSocketPath();
  const server = net.createServer((_socket) => {
    // Deliberately do not answer
  });

  await new Promise<void>((resolve) => server.listen(sockPath, resolve));

  try {
    await assert.rejects(
      async () => {
        await forwardControl(sockPath, "abort", { timeoutMs: 50 });
      },
      (err: unknown) => {
        assert.ok(err instanceof ControlError);
        assert.equal((err as ControlError).code, "timeout");
        return true;
      }
    );
  } finally {
    server.close();
    cleanupSocket(sockPath);
  }
});

test("forwardControl: missing socket returns no_socket", async () => {
  const nonExistent = path.join(os.tmpdir(), "pi-sync-does-not-exist.sock");
  await assert.rejects(
    async () => {
      await forwardControl(nonExistent, "abort", { timeoutMs: 100 });
    },
    (err: unknown) => {
      assert.ok(err instanceof ControlError);
      assert.equal((err as ControlError).code, "no_socket");
      return true;
    }
  );
});

test("forwardControl: malformed response returns invalid_frame", async () => {
  const sockPath = tempSocketPath();
  const server = net.createServer((socket) => {
    socket.on("data", () => {
      socket.write("not-valid-json\n");
    });
  });

  await new Promise<void>((resolve) => server.listen(sockPath, resolve));

  try {
    await assert.rejects(
      async () => {
        await forwardControl(sockPath, "abort");
      },
      (err: unknown) => {
        assert.ok(err instanceof ControlError);
        assert.equal((err as ControlError).code, "invalid_frame");
        return true;
      }
    );
  } finally {
    server.close();
    cleanupSocket(sockPath);
  }
});

test("forwardControl: rejected response returns rejected error", async () => {
  const sockPath = tempSocketPath();
  const server = net.createServer((socket) => {
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      if (buffer.includes("\n")) {
        const frame = JSON.parse(buffer.split("\n")[0]);
        const response = {
          version: 1,
          kind: "control-result",
          id: frame.id,
          ok: false,
          error: "busy"
        };
        socket.write(`${JSON.stringify(response)}\n`);
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(sockPath, resolve));

  try {
    await assert.rejects(
      async () => {
        await forwardControl(sockPath, "abort");
      },
      (err: unknown) => {
        assert.ok(err instanceof ControlError);
        assert.equal((err as ControlError).code, "rejected");
        return true;
      }
    );
  } finally {
    server.close();
    cleanupSocket(sockPath);
  }
});

test("forwardControl: the `send` command carries its text payload", async () => {
  const sockPath = tempSocketPath();
  let received: { command?: string; text?: string } | null = null;
  const server = net.createServer((socket) => {
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      if (!buffer.includes("\n")) return;
      received = JSON.parse(buffer.split("\n")[0]);
      socket.write(`${JSON.stringify({ version: 1, kind: "control-result", id: (received as { id?: string }).id, ok: true })}\n`);
    });
  });

  await new Promise<void>((resolve) => server.listen(sockPath, resolve));

  try {
    const result = await forwardControl(sockPath, "send", { text: "mensaje de prueba" });
    assert.equal(result.ok, true);
    assert.ok(received !== null, "el frame llegó al socket");
    assert.equal(received?.command, "send");
    assert.equal(received?.text, "mensaje de prueba");
  } finally {
    server.close();
    cleanupSocket(sockPath);
  }
});
