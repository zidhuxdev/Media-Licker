import assert from "node:assert/strict";
import test from "node:test";
import { assertSafeUrl, extractUrl, isPrivateIp, UnsafeUrlError } from "../src/url-guard.js";

test("extractUrl parses clean URLs and strips trailing punctuation", () => {
  const u = extractUrl("Check this out: https://youtu.be/dQw4w9WgXcQ!");
  assert.equal(u?.href, "https://youtu.be/dQw4w9WgXcQ");
  assert.equal(extractUrl("no url here"), null);
});

test("isPrivateIp catches IPv4, CGNAT, IPv6, IPv4-mapped IPv6, and NAT64", () => {
  assert.equal(isPrivateIp("127.0.0.1"), true);
  assert.equal(isPrivateIp("10.0.0.5"), true);
  assert.equal(isPrivateIp("172.16.10.2"), true);
  assert.equal(isPrivateIp("192.168.1.1"), true);
  assert.equal(isPrivateIp("169.254.169.254"), true);
  assert.equal(isPrivateIp("100.64.0.1"), true);
  assert.equal(isPrivateIp("::1"), true);
  assert.equal(isPrivateIp("fe80::1"), true);
  assert.equal(isPrivateIp("fd12:3456::1"), true);
  assert.equal(isPrivateIp("::ffff:127.0.0.1"), true);
  assert.equal(isPrivateIp("::ffff:169.254.169.254"), true);
  assert.equal(isPrivateIp("64:ff9b::169.254.169.254"), true);

  assert.equal(isPrivateIp("8.8.8.8"), false);
  assert.equal(isPrivateIp("2606:4700:4700::1111"), false);
});

test("assertSafeUrl rejects non-http schemes, credentials, internal hosts, and unresolvable hosts", async () => {
  await assert.rejects(() => assertSafeUrl("file:///etc/passwd"), UnsafeUrlError);
  await assert.rejects(() => assertSafeUrl("http://user:pass@example.com/v"), UnsafeUrlError);
  await assert.rejects(() => assertSafeUrl("http://localhost:8080/health"), UnsafeUrlError);
  await assert.rejects(() => assertSafeUrl("http://metadata.google.internal/computeMetadata/v1/"), UnsafeUrlError);
  await assert.rejects(() => assertSafeUrl("http://[::ffff:169.254.169.254]/"), UnsafeUrlError);
  await assert.rejects(() => assertSafeUrl("https://nonexistent.invalid-domain-check.test/video"), UnsafeUrlError);

  const allowedPrivate = await assertSafeUrl("http://127.0.0.1:8080/test", { allowPrivate: true });
  assert.equal(allowedPrivate, "http://127.0.0.1:8080/test");
});
