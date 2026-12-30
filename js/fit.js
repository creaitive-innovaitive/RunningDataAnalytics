/* Reads a Garmin activity download (a ZIP holding one FIT file) and works out the pace
   over part of a run. DOM free so it can be tested with node. */

export async function unzipFit(buffer) {
  const view = new DataView(buffer);
  let end = buffer.byteLength - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error("Garmin didn't return an activity file");

  let entry = view.getUint32(end + 16, true);
  for (let i = 0; i < view.getUint16(end + 10, true); i++) {
    const method = view.getUint16(entry + 10, true),
      size = view.getUint32(entry + 20, true),
      nameLength = view.getUint16(entry + 28, true),
      local = view.getUint32(entry + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(buffer, entry + 46, nameLength));
    if (name.toLowerCase().endsWith(".fit")) {
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const data = buffer.slice(start, start + size);
      if (method === 0) return data;
      return new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer();
    }
    entry += 46 + nameLength + view.getUint16(entry + 30, true) + view.getUint16(entry + 32, true);
  }
  throw new Error("This activity has no FIT file (it may have been added by hand in Garmin)");
}

const RECORD = 20,
  EVENT = 21;

/** Returns [seconds on the watch timer, metres, heart rate or 0] samples. Pauses are left out. */
export function parseFit(buffer) {
  const view = new DataView(buffer);
  const headerSize = view.getUint8(0);
  const end = Math.min(headerSize + view.getUint32(4, true), buffer.byteLength);
  const definitions = [];
  const samples = [];
  let pos = headerSize,
    lastTime = 0,
    firstTime = null,
    stoppedAt = null,
    paused = 0;

  while (pos < end) {
    const header = view.getUint8(pos++);
    const compressed = header & 0x80;

    if (!compressed && header & 0x40) {
      const little = view.getUint8(pos + 1) === 0;
      const def = { global: view.getUint16(pos + 2, little), little, size: 0, at: {} };
      const count = view.getUint8(pos + 4);
      pos += 5;
      for (let i = 0; i < count; i++, pos += 3) {
        def.at[view.getUint8(pos)] = def.size;
        def.size += view.getUint8(pos + 1);
      }
      if (header & 0x20) {
        const extra = view.getUint8(pos++);
        for (let i = 0; i < extra; i++, pos += 3) def.size += view.getUint8(pos + 1);
      }
      definitions[header & 0x0f] = def;
      continue;
    }

    const def = definitions[compressed ? (header >> 5) & 3 : header & 0x0f];
    if (!def) throw new Error("Couldn't read the activity file");
    const { at, little } = def;
    const uint32 = (field) => (field in at ? view.getUint32(pos + at[field], little) : 0xffffffff);
    const byte = (field) => (field in at ? view.getUint8(pos + at[field]) : 0xff);

    let time = uint32(253);
    if (compressed) {
      // Only the low 5 bits are stored; roll forward from the last full timestamp.
      const offset = header & 0x1f;
      time = lastTime - (lastTime % 32) + offset + (offset < lastTime % 32 ? 32 : 0);
    }
    if (time !== 0xffffffff) lastTime = time;

    if (def.global === EVENT && byte(0) === 0) {
      const type = byte(1);
      if (type === 0 && stoppedAt !== null) {
        paused += lastTime - stoppedAt;
        stoppedAt = null;
      } else if ((type === 1 || type === 4) && stoppedAt === null) {
        stoppedAt = lastTime;
      }
    } else if (def.global === RECORD) {
      const distance = uint32(5);
      if (distance !== 0xffffffff && lastTime) {
        firstTime ??= lastTime;
        const heartRate = byte(3);
        samples.push([(stoppedAt ?? lastTime) - firstTime - paused, distance / 100, heartRate === 0xff ? 0 : heartRate]);
      }
    }
    pos += def.size;
  }
  return samples;
}

/** Time, pace and heart rate between two distances, in km. */
export function stretchStats(samples, fromKm, toKm) {
  if (!samples.length) throw new Error("This activity has no distance data");
  const total = samples.at(-1)[1];
  if (!(fromKm >= 0 && toKm > fromKm)) throw new Error("“To” needs to be further than “From”");
  if (toKm * 1000 > total + 20) throw new Error(`This run is only ${(total / 1000).toFixed(2)} km`);

  const points = samples[0][1] > 0 ? [[0, 0, 0], ...samples] : samples;
  const from = fromKm * 1000,
    to = Math.min(toKm * 1000, total);
  const timeBetween = (a, b, metres) => a[0] + ((b[0] - a[0]) * (metres - a[1])) / (b[1] - a[1] || 1);

  // Leave at the last moment on the start mark and arrive at the first on the end mark,
  // so standing still on either boundary doesn't count.
  let i = points.findIndex((p) => p[1] > from);
  const start = i > 0 ? timeBetween(points[i - 1], points[i], from) : points[0][0];
  i = points.findIndex((p) => p[1] >= to);
  const finish = i > 0 ? timeBetween(points[i - 1], points[i], to) : points[0][0];

  let beats = 0,
    measured = 0,
    maxHr = 0;
  for (let n = 1; n < points.length; n++) {
    const [time, , hr] = points[n];
    const overlap = Math.min(time, finish) - Math.max(points[n - 1][0], start);
    if (overlap > 0 && hr) {
      beats += hr * overlap;
      measured += overlap;
      maxHr = Math.max(maxHr, hr);
    }
  }

  const seconds = finish - start;
  return { seconds, paceSecPerKm: seconds / ((to - from) / 1000), hrAvg: measured ? Math.round(beats / measured) : null, hrMax: maxHr || null };
}
