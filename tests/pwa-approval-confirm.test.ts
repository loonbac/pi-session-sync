import test from "node:test";
import assert from "node:assert/strict";
import { canRespondToConfirm, confirmStatusText, type ApprovalConfirmState } from "../client/src/components/primitives/ApprovalConfirm.tsx";

test("canRespondToConfirm allows responding only from idle", () => {
  const idle: ApprovalConfirmState = { kind: "idle" };
  const sending: ApprovalConfirmState = { kind: "sending" };
  const granted: ApprovalConfirmState = { kind: "resolved", decision: "granted" };
  const denied: ApprovalConfirmState = { kind: "resolved", decision: "denied" };

  assert.equal(canRespondToConfirm(idle), true);
  assert.equal(canRespondToConfirm(sending), false);
  assert.equal(canRespondToConfirm(granted), false);
  assert.equal(canRespondToConfirm(denied), false);
});

test("confirmStatusText covers every discriminated state", () => {
  assert.equal(confirmStatusText({ kind: "idle" }), "Esperando tu respuesta");
  assert.equal(confirmStatusText({ kind: "sending" }), "Enviando respuesta…");
  assert.equal(confirmStatusText({ kind: "resolved", decision: "granted" }), "Permiso concedido");
  assert.equal(confirmStatusText({ kind: "resolved", decision: "denied" }), "Permiso rechazado");
});
