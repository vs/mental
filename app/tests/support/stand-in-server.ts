import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ServerPlan } from "./servers.ts";

interface Message {
  id?: number;
  method?: string;
}

/**
 * A language server that does what the plan in its folder says for this start,
 * and notes there each start and each message it gets. It frames messages
 * itself, so that a mistake of the app's library shows.
 */
const folder = process.argv[2] as string;
const starts = join(folder, "starts");
const before = existsSync(starts)
  ? readFileSync(starts, "utf8").trimEnd().split("\n").length
  : 0;
appendFileSync(starts, `${process.pid}\n`);
const plans: ServerPlan[] = JSON.parse(
  readFileSync(join(folder, "plans.json"), "utf8"),
);
const plan = plans[Math.min(before, plans.length - 1)] as ServerPlan;

function send(message: object): void {
  const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }));
  process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
  process.stdout.write(body);
}

function loaded(): void {
  for (const params of plan.statuses ?? []) {
    send({ method: "experimental/serverStatus", params });
  }
}

function take({ id, method = "" }: Message): void {
  if (method === plan.exitsOn) process.exit(3);
  if (method === plan.writesRawOn) process.stdout.write(plan.raw ?? "");
  if (method === "initialized") initialized();
  const isQuestion = id !== undefined && method !== "";
  if (isQuestion && method !== plan.neverAnswers) answer(id, method);
}

function initialized(): void {
  if (plan.deafens) setInterval(() => {}, 1_000);
  if (plan.deafens === "pause") process.stdin.pause();
  if (plan.deafens === "close") process.stdin.destroy();
  for (const [id, method] of (plan.asks ?? []).entries()) {
    send({ id, method, params: { items: [{}], token: 1 } });
  }
  setTimeout(loaded, plan.loadsForMs ?? 0);
}

function sendLate(given: object): void {
  const { lateUntil, lateMs } = plan;
  if (lateUntil === undefined) setTimeout(send, lateMs, given);
  else if (existsSync(lateUntil)) send(given);
  else setTimeout(sendLate, 20, given);
}

let overtakings = plan.times ?? 0;

function answer(id: number, method: string): void {
  if (method === plan.overtaken && overtakings > 0) {
    overtakings -= 1;
    send({ id, error: { code: -32801, message: "content modified" } });
    return;
  }
  const message = plan.errors?.[method];
  const usual = method === "initialize" ? { capabilities: {} } : null;
  const next = plan.answersInTurn?.[method]?.shift();
  const given = message
    ? { id, error: { code: -32803, message } }
    : { id, result: next ?? plan.answers?.[method] ?? usual };
  if (method === plan.answersLate) sendLate(given);
  else send(given);
}

let held = Buffer.alloc(0);
process.stdin.on("data", (chunk: Buffer) => {
  held = Buffer.concat([held, chunk]);
  for (;;) {
    const start = held.indexOf("\r\n\r\n") + 4;
    if (start < 4) return;
    const [, length] = /Content-Length: (\d+)/.exec(held.toString()) ?? [];
    const end = start + Number(length);
    if (held.length < end) return;
    const text = held.toString("utf8", start, end);
    held = held.subarray(end);
    appendFileSync(join(folder, "received"), `${text}\n`);
    take(JSON.parse(text));
  }
});
process.stdin.on("end", () => process.exit());
process.stderr.write(plan.stderr ?? "");
if (plan.exitsAtStart) {
  process.exitCode = 4;
  process.stdin.destroy();
}
