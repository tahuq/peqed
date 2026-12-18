// peqed: entity limit
// Audits <!ENTITY> declarations: expansion size, external entities, recursion, unused ones.
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const VERSION = "0.3.6";
export const ENTITY_LIMIT = 1000;

export type Status = "OK" | "WARN" | "FIXABLE";
export interface Finding { element: number; status: Status; text: string; size?: number; decl: string }

const DECL = /<!ENTITY\s+(%\s+)?([\w.:-]+)\s+(?:(SYSTEM|PUBLIC)\b[^>]*|"([^"]*)"|'([^']*)')\s*>/g;
const PREDEFINED = new Set(["amp", "lt", "gt", "quot", "apos"]);

/** Expanded length of a value; Infinity when it refers to an unknown or recursive entity. */
export function expandedSize(value: string, defs: Map<string, string>, stack: string[] = []): number {
  let total = 0, last = 0;
  for (const m of value.matchAll(/&([#\w.:-]+);/g)) {
    total += m.index! - last;
    last = m.index! + m[0].length;
    const n = m[1];
    if (n.startsWith("#") || PREDEFINED.has(n)) total += 1;
    else if (!defs.has(n) || stack.includes(n)) return Infinity;
    else total += expandedSize(defs.get(n)!, defs, [...stack, n]);
  }
  return total + value.length - last;
}

export function analyze(xml: string, first = Infinity, stop = false): Finding[] {
  const decls = [...xml.matchAll(DECL)];
  const defs = new Map<string, string>();
  for (const d of decls) if (!d[1] && !d[3] && !defs.has(d[2])) defs.set(d[2], d[4] ?? d[5] ?? "");
  const out: Finding[] = [];
  for (const d of decls) {
    if (out.length >= first) break;
    const name = d[2];
    const refs = (xml.match(new RegExp(`[&${d[1] ? "%" : "&"}]${name.replace(/[.]/g, "\\.")};`, "g")) ?? []).length;
    let status: Status = "OK";
    let size: number | undefined;
    if (d[3]) status = "WARN"; // SYSTEM / PUBLIC: external entity (XXE)
    else if (!d[1]) {
      size = expandedSize(defs.get(name)!, defs, [name]);
      if (size > ENTITY_LIMIT) status = "WARN";
    }
    if (status === "OK" && refs === 0) status = "FIXABLE";
    out.push({ element: out.length + 1, status, text: d[0].replace(/\s+/g, " "), size, decl: d[0] });
    if (stop && status !== "OK") break;
  }
  return out;
}

export function run(argv: string[]): number {
  let stdin = false, stop = false, quiet = false, json = false, apply = false;
  const paths: string[] = [];
  for (const a of argv) {
    if (a === "--from-stdin") stdin = true;
    else if (a === "--stop") stop = true;
    else if (a === "--no-output") quiet = true;
    else if (a === "--json") json = true;
    else if (a === "--apply") apply = true;
    else if (a.startsWith("--")) { console.error("peqed: unknown option " + a); return 2; }
    else paths.push(a);
  }
  if (!stdin && paths.length !== 1) { console.error("usage: peqed [--from-stdin] [--stop] [--no-output] [--json] [--apply] FILE"); return 2; }
  let xml: string;
  try { xml = readFileSync(stdin ? 0 : paths[0], "utf8"); }
  catch (e) { console.error("peqed: cannot read input: " + (e as Error).message); return 2; }
  const found = analyze(xml, Infinity, stop);
  if (!quiet) {
    if (json) console.log(JSON.stringify(found.map((f) => ({ element: f.element, status: f.status, text: f.text.slice(0, 70) }))));
    else for (const f of found) console.log(`[${f.status}] peqed element=${f.element} ${f.text.slice(0, 70)}`);
  }
  if (apply && !stdin) {
    let out = xml;
    for (const f of found) if (f.status === "FIXABLE") out = out.replace(f.decl, "");
    writeFileSync(paths[0] + ".fixed", out);
  }
  return found.some((f) => f.status !== "OK") ? 1 : 0;
}

export function selfTest(): void {
  const eq = (a: unknown, b: unknown) => { if (a !== b) throw new Error(`expected ${String(b)}, got ${String(a)}`); };
  const st = (x: string) => analyze(x).map((f) => f.status).join(",");
  const defs = new Map([["a", "0123456789"], ["b", "&a;&a;&a;"]]);
  eq(expandedSize("x&b;y", defs), 32);
  eq(expandedSize("&nope;", defs), Infinity);
  eq(expandedSize("&amp;&#65;", defs), 2);
  eq(st('<!DOCTYPE r [<!ENTITY a "hi">]><r>&a;</r>'), "OK");
  eq(st('<!DOCTYPE r [<!ENTITY a "hi">]><r/>'), "FIXABLE");
  eq(st('<!DOCTYPE r [<!ENTITY x SYSTEM "file:///etc/passwd">]><r>&x;</r>'), "WARN");
  eq(st('<!DOCTYPE r [<!ENTITY a "&b;"><!ENTITY b "&a;">]><r>&a;</r>'), "WARN,WARN");
  const big = '<!ENTITY a "' + "x".repeat(600) + '"><!ENTITY b "&a;&a;">';
  eq(st("<!DOCTYPE r [" + big + "]><r>&b;&a;</r>"), "OK,WARN");
  eq(analyze('<!ENTITY a "1"><!ENTITY b "2">', 1).length, 1);
  eq(run([]), 2);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  if (process.argv.includes("--self-test")) { selfTest(); console.log("self-test ok"); process.exit(0); }
  process.exit(run(process.argv.slice(2)));
}
