#!/usr/bin/env node
// Checks the 64-bit native libraries inside an APK or app bundle for 16 KB page support: every
// PT_LOAD segment must be aligned to at least 0x4000. Prints one line per library and ends with
// `native-libraries=<count>`. Exits 1 when a library is under-aligned or cannot be read.
//
//   node scripts/ci/check-android-16kb.mjs <file.apk|file.aab>
//
// Only arm64-v8a and x86_64 matter: 32-bit devices keep 4 KB pages. No dependencies.
import { readFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';

const PAGE = 0x4000n;
const LIBRARY = /^(?:[^/]+\/)?lib\/(?:arm64-v8a|x86_64)\/[^/]+\.so$/;

function entries(zip) {
  let end = -1;
  for (let at = zip.length - 22; at >= 0 && at >= zip.length - 22 - 0xffff; at--) {
    if (zip.readUInt32LE(at) === 0x06054b50) {
      end = at;
      break;
    }
  }
  if (end < 0) throw new Error('not a zip file (no end-of-central-directory record)');
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  if (count === 0xffff || at === 0xffffffff) throw new Error('ZIP64 archives are not supported');
  const found = [];
  for (let i = 0; i < count; i++) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error('damaged zip central directory');
    const method = zip.readUInt16LE(at + 10);
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const commentLength = zip.readUInt16LE(at + 32);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    found.push({ name, method, size, local });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return found;
}

function contents(zip, entry) {
  const at = entry.local;
  if (zip.readUInt32LE(at) !== 0x04034b50) throw new Error(`damaged zip entry ${entry.name}`);
  const start = at + 30 + zip.readUInt16LE(at + 26) + zip.readUInt16LE(at + 28);
  const data = zip.subarray(start, start + entry.size);
  if (entry.method === 0) return data;
  if (entry.method === 8) return inflateRawSync(data);
  throw new Error(`unsupported compression ${entry.method} for ${entry.name}`);
}

/** The smallest PT_LOAD alignment of a 64-bit little-endian ELF file. */
function loadAlignment(elf) {
  if (elf.length < 64 || elf.readUInt32BE(0) !== 0x7f454c46) throw new Error('not an ELF file');
  if (elf[4] !== 2 || elf[5] !== 1) throw new Error('not a 64-bit little-endian ELF file');
  const table = Number(elf.readBigUInt64LE(32));
  const entrySize = elf.readUInt16LE(54);
  const count = elf.readUInt16LE(56);
  let smallest = null;
  for (let i = 0; i < count; i++) {
    const at = table + i * entrySize;
    if (elf.readUInt32LE(at) !== 1) continue; // PT_LOAD
    const align = elf.readBigUInt64LE(at + 48);
    if (smallest === null || align < smallest) smallest = align;
  }
  if (smallest === null) throw new Error('no PT_LOAD segment');
  return smallest;
}

const [file] = process.argv.slice(2);
if (!file) {
  console.error('usage: check-android-16kb.mjs <file.apk|file.aab>');
  process.exit(2);
}

let failed = false;
let libraries = 0;
try {
  const zip = readFileSync(file);
  for (const entry of entries(zip)) {
    if (!LIBRARY.test(entry.name)) continue;
    libraries++;
    try {
      const align = loadAlignment(contents(zip, entry));
      const ok = align >= PAGE;
      if (!ok) failed = true;
      console.log(`${file}: ${entry.name}: LOAD alignment 0x${align.toString(16)}${ok ? '' : ', below 0x4000'}`);
    } catch (error) {
      failed = true;
      console.log(`${file}: ${entry.name}: ${error.message}`);
    }
  }
} catch (error) {
  console.log(`${file}: ${error.message}`);
  process.exit(1);
}
console.log(`native-libraries=${libraries}`);
process.exit(failed ? 1 : 0);
