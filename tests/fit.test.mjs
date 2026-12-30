import test from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import { unzipFit, parseFit, stretchStats } from "../js/fit.js";

const u32 = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
const definition = (local, global, fields) => [0x40 | local, 0, 0, global, 0, fields.length, ...fields.flatMap(([n, size]) => [n, size, 0])];
const event = (time, type) => [0x01, ...u32(time), 0, type];
const record = (time, metres, hr) => [0x00, ...u32(time), ...u32(metres * 100), hr];

// 3 m/s, paused for 60 s at 300 m
function sampleFit() {
  const body = [
    ...definition(0, 20, [[253, 4], [5, 4], [3, 1]]),
    ...definition(1, 21, [[253, 4], [0, 1], [1, 1]]),
    ...event(1000, 0),
  ];
  for (let s = 0; s <= 100; s++) body.push(...record(1000 + s, s * 3, 140));
  body.push(...event(1100, 4), ...event(1160, 0));
  for (let s = 1; s <= 100; s++) body.push(...record(1160 + s, 300 + s * 3, 160));
  return new Uint8Array([12, 16, 0, 0, ...u32(body.length), ...Buffer.from(".FIT"), ...body, 0, 0]).buffer;
}

function zip(name, data) {
  const packed = deflateRawSync(Buffer.from(data));
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(packed.length, 20);
  central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(30 + name.length + packed.length, 16);
  const all = Buffer.concat([local, Buffer.from(name), packed, central, Buffer.from(name), end]);
  return all.buffer.slice(all.byteOffset, all.byteOffset + all.length);
}

test("reads a zipped FIT file and leaves pauses out of a stretch", async () => {
  const samples = parseFit(await unzipFit(zip("123_ACTIVITY.fit", sampleFit())));
  assert.equal(samples.length, 201);
  assert.equal(samples.at(-1)[0], 200);
  const stats = stretchStats(samples, 0.15, 0.45);
  assert.equal(Math.round(stats.seconds), 100);
  assert.equal(Math.round(stats.paceSecPerKm), 333);
  assert.equal(stats.hrAvg, 150);
  assert.equal(stats.hrMax, 160);
});

test("rejects a stretch beyond the run or back to front", () => {
  const samples = parseFit(sampleFit());
  assert.throws(() => stretchStats(samples, 0, 5), /only 0.60 km/);
  assert.throws(() => stretchStats(samples, 0.4, 0.2), /further/);
});
