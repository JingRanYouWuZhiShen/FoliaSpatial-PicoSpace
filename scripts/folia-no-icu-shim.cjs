'use strict';

/**
 * Polyfills full WHATWG `TextDecoder` (`{ fatal: true }`, `utf-16le`, `latin1`) and minimal `Intl`
 * for `nodejs-mobile` Android builds compiled with `--without-intl` (`!process.versions.icu`),
 * preventing `TypeError [ERR_NO_ICU]: "fatal" option is not supported on Node.js compiled without ICU`
 * in `@neteasecloudmusicapienhanced/api/util/crypto.js` and transitive modules.
 */
function isStrictValidUtf8(bytes) {
  let i = 0;
  const len = bytes.length;
  while (i < len) {
    const b0 = bytes[i];
    if (b0 <= 0x7f) {
      i += 1;
      continue;
    }
    if (b0 >= 0xc2 && b0 <= 0xdf) {
      if (i + 1 >= len) return false;
      const b1 = bytes[i + 1];
      if ((b1 & 0xc0) !== 0x80) return false;
      i += 2;
      continue;
    }
    if (b0 >= 0xe0 && b0 <= 0xef) {
      if (i + 2 >= len) return false;
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80) return false;
      if (b0 === 0xe0 && b1 < 0xa0) return false; // overlong
      if (b0 === 0xed && b1 >= 0xa0) return false; // UTF-16 surrogate halves U+D800..U+DFFF
      i += 3;
      continue;
    }
    if (b0 >= 0xf0 && b0 <= 0xf4) {
      if (i + 3 >= len) return false;
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      const b3 = bytes[i + 3];
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80) return false;
      if (b0 === 0xf0 && b1 < 0x90) return false; // overlong
      if (b0 === 0xf4 && b1 >= 0x90) return false; // > U+10FFFF
      i += 4;
      continue;
    }
    return false;
  }
  return true;
}

function toUint8Array(input) {
  if (input == null) return new Uint8Array(0);
  if (input instanceof Uint8Array) return input;
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  if (input instanceof ArrayBuffer || (typeof SharedArrayBuffer !== 'undefined' && input instanceof SharedArrayBuffer)) {
    return new Uint8Array(input);
  }
  throw new TypeError('The "input" argument must be an instance of ArrayBuffer or ArrayBufferView.');
}

function normalizeLabel(label) {
  const raw = String(label === undefined ? 'utf-8' : label).trim().toLowerCase();
  if (raw === 'utf-8' || raw === 'utf8' || raw === 'unicode-1-1-utf-8') return 'utf-8';
  if (raw === 'utf-16le' || raw === 'utf-16' || raw === 'ucs-2') return 'utf-16le';
  if (raw === 'latin1' || raw === 'iso-8859-1' || raw === 'ascii' || raw === 'us-ascii' || raw === 'windows-1252') {
    return 'latin1';
  }
  return raw;
}

function installNoIcuShim() {
  if (process.versions && process.versions.icu) {
    return;
  }

  class NoIcuTextDecoder {
    constructor(label = 'utf-8', options = {}) {
      if (options !== null && typeof options !== 'object') {
        throw new TypeError('The "options" argument must be of type object.');
      }
      const enc = normalizeLabel(label);
      if (enc !== 'utf-8' && enc !== 'utf-16le' && enc !== 'latin1') {
        throw new RangeError(`The "${label}" encoding is not supported`);
      }
      this._encoding = enc;
      this._fatal = Boolean(options && options.fatal);
      this._ignoreBOM = Boolean(options && options.ignoreBOM);
    }

    get encoding() {
      return this._encoding;
    }

    get fatal() {
      return this._fatal;
    }

    get ignoreBOM() {
      return this._ignoreBOM;
    }

    decode(input) {
      const bytes = toUint8Array(input);
      if (bytes.byteLength === 0) return '';

      if (this._encoding === 'utf-8') {
        if (this._fatal && !isStrictValidUtf8(bytes)) {
          throw new TypeError('The encoded data was not valid for encoding utf-8');
        }
        let slice = bytes;
        if (!this._ignoreBOM && slice.length >= 3 && slice[0] === 0xef && slice[1] === 0xbb && slice[2] === 0xbf) {
          slice = slice.subarray(3);
        }
        return Buffer.from(slice.buffer, slice.byteOffset, slice.byteLength).toString('utf8');
      }

      if (this._encoding === 'utf-16le') {
        if (this._fatal && (bytes.byteLength % 2 !== 0)) {
          throw new TypeError('The encoded data was not valid for encoding utf-16le');
        }
        let slice = bytes;
        if (!this._ignoreBOM && slice.length >= 2 && slice[0] === 0xff && slice[1] === 0xfe) {
          slice = slice.subarray(2);
        }
        return Buffer.from(slice.buffer, slice.byteOffset, slice.byteLength).toString('utf16le');
      }

      return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
    }
  }

  globalThis.TextDecoder = NoIcuTextDecoder;
  try {
    const utilMod = require('util');
    const nodeUtilMod = require('node:util');
    utilMod.TextDecoder = NoIcuTextDecoder;
    nodeUtilMod.TextDecoder = NoIcuTextDecoder;
  } catch {
    // Ignore read-only bindings if any
  }

  if (typeof globalThis.Intl === 'undefined') {
    globalThis.Intl = {};
  }
  if (typeof globalThis.Intl.Segmenter !== 'function') {
    globalThis.Intl.Segmenter = class Segmenter {
      constructor(locales, options) {
        this._granularity = (options && options.granularity) || 'grapheme';
      }
      segment(input) {
        const str = String(input ?? '');
        return {
          *[Symbol.iterator]() {
            let index = 0;
            for (const ch of str) {
              yield { segment: ch, index, input: str };
              index += ch.length;
            }
          },
        };
      }
      resolvedOptions() {
        return { locale: 'zh-CN', granularity: this._granularity };
      }
    };
  }
  if (typeof globalThis.Intl.Collator !== 'function') {
    globalThis.Intl.Collator = class Collator {
      compare(a, b) {
        const sa = String(a ?? '');
        const sb = String(b ?? '');
        return sa < sb ? -1 : sa > sb ? 1 : 0;
      }
    };
  }
}

installNoIcuShim();

module.exports = { installNoIcuShim, isStrictValidUtf8 };
