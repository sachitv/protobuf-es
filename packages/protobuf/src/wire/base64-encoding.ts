// Copyright 2021-2025 Buf Technologies, Inc.
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//      http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

/* eslint-disable @typescript-eslint/no-unnecessary-condition, @typescript-eslint/strict-boolean-expressions, no-case-declarations, @typescript-eslint/no-implied-eval */

// Private, file-local helper types for experimental runtime base64 helpers.
// These are not exported; they only exist to give the local casts a concrete
// shape so linters / typecheckers don't complain about wide `any` usages.
type _FutureUint8Array = {
  fromBase64?: (
    base64Str: string,
    opts?: { alphabet?: "base64" | "base64url" },
  ) => Uint8Array;
  toBase64?: (
    this: Uint8Array,
    opts?: { alphabet?: "base64" | "base64url"; omitPadding?: boolean },
  ) => string;
};

let _decode: ((base64Str: string) => Uint8Array) | undefined;
let _encode:
  | ((bytes: Uint8Array, encoding: "std" | "std_raw" | "url") => string)
  | undefined;

/**
 * Decodes a base64 string to a byte array.
 *
 * - ignores white-space, including line breaks and tabs
 * - allows inner padding (can decode concatenated base64 strings)
 * - does not require padding
 * - understands base64url encoding:
 *   "-" instead of "+",
 *   "_" instead of "/",
 *   no padding
 */
export function base64Decode(base64Str: string): Uint8Array {
  if (!_decode) {
    _decode = detectDecode();
  }
  return _decode(base64Str);
}

/**
 * Encode a byte array to a base64 string.
 *
 * By default, this function uses the standard base64 encoding with padding.
 *
 * To encode without padding, use encoding = "std_raw".
 *
 * To encode with the URL encoding, use encoding = "url", which replaces the
 * characters +/ by their URL-safe counterparts -_, and omits padding.
 */
export function base64Encode(
  bytes: Uint8Array,
  encoding: "std" | "std_raw" | "url" = "std",
): string {
  if (!_encode) {
    _encode = detectEncode();
  }
  return _encode(bytes, encoding);
}

export function builtinBase64Decode(base64Str: string): Uint8Array {
  try {
    const fromBase64 = (globalThis.Uint8Array as unknown as _FutureUint8Array)
      .fromBase64;
    if (fromBase64) {
      return fromBase64(base64Str, { alphabet: "base64url" });
    }
    // If the runtime advertises the API but the function is missing, fall back.
    return fallbackBase64Decode(base64Str);
  } catch {
    // In case there is padding. The built-in APIs don't support inner padding.
    return fallbackBase64Decode(base64Str);
  }
}

export function builtinBase64Encode(
  bytes: Uint8Array,
  encoding: "std" | "std_raw" | "url",
): string {
  switch (encoding) {
    case "std":
      return (
        (bytes as unknown as _FutureUint8Array).toBase64 ??
        ((): string => {
          throw new Error("toBase64 not supported on this runtime");
        })
      ).call(bytes, { alphabet: "base64" });
    case "std_raw":
      return (
        (bytes as unknown as _FutureUint8Array).toBase64 ??
        ((): string => {
          throw new Error("toBase64 not supported on this runtime");
        })
      ).call(bytes, {
        alphabet: "base64",
        omitPadding: true,
      });
    case "url":
      return (
        (bytes as unknown as _FutureUint8Array).toBase64 ??
        ((): string => {
          throw new Error("toBase64 not supported on this runtime");
        })
      ).call(bytes, {
        alphabet: "base64url",
        omitPadding: true,
      });
  }
}
function detectDecode(): (base64Str: string) => Uint8Array {
  // 1. Uint8Array.fromBase64() - very new, but ideal
  if ((globalThis.Uint8Array as unknown as _FutureUint8Array)?.fromBase64) {
    return builtinBase64Decode;
  }
  // 2. nodejs Buffer does not support inner padding.
  // 3. window.atob() does not support base64url.
  // 4. fallback
  return fallbackBase64Decode;
}

function detectEncode(): (
  bytes: Uint8Array,
  encoding: "std" | "std_raw" | "url",
) => string {
  // 1. Uint8Array.prototype.toBase64() - very new, but ideal
  if (
    (globalThis.Uint8Array?.prototype as unknown as _FutureUint8Array).toBase64
  ) {
    return builtinBase64Encode;
  }
  // 2. nodejs Buffer cannot remove padding when encoding for std_raw and url.
  // 3. window.btoa() cannot remove padding when encoding for std_raw and url
  // 4. fallback
  return fallbackBase64Encode;
}

function fallbackBase64Decode(base64Str: string): Uint8Array {
  const table = getDecodeTable();
  // estimate byte size, not accounting for inner padding and whitespace
  let es = (base64Str.length * 3) / 4;
  if (base64Str[base64Str.length - 2] == "=") es -= 2;
  else if (base64Str[base64Str.length - 1] == "=") es -= 1;

  const bytes = new Uint8Array(es);
  let bytePos = 0, // position in byte array
    groupPos = 0, // position in base64 group
    b: number, // current byte
    p = 0; // previous byte
  for (let i = 0; i < base64Str.length; i++) {
    b = table[base64Str.charCodeAt(i)];
    if (b === undefined) {
      switch (base64Str[i]) {
        // @ts-ignore TS7029: Fallthrough case in switch -- ignore instead of expect-error for compiler settings without noFallthroughCasesInSwitch: true
        case "=":
          groupPos = 0; // reset state when padding found
        case "\n":
        case "\r":
        case "\t":
        case " ":
          continue; // skip white-space, and padding
        default:
          throw Error("invalid base64 string");
      }
    }
    switch (groupPos) {
      case 0:
        p = b;
        groupPos = 1;
        break;
      case 1:
        bytes[bytePos++] = (p << 2) | ((b & 48) >> 4);
        p = b;
        groupPos = 2;
        break;
      case 2:
        bytes[bytePos++] = ((p & 15) << 4) | ((b & 60) >> 2);
        p = b;
        groupPos = 3;
        break;
      case 3:
        bytes[bytePos++] = ((p & 3) << 6) | b;
        groupPos = 0;
        break;
    }
  }
  if (groupPos == 1) throw Error("invalid base64 string");
  return bytes.subarray(0, bytePos);
}

function fallbackBase64Encode(
  bytes: Uint8Array,
  encoding: "std" | "std_raw" | "url" = "std",
) {
  const table = getEncodeTable(encoding);
  const pad = encoding == "std";
  let base64 = "",
    groupPos = 0, // position in base64 group
    b: number, // current byte
    p = 0; // carry over from previous byte

  for (let i = 0; i < bytes.length; i++) {
    b = bytes[i];
    switch (groupPos) {
      case 0:
        base64 += table[b >> 2];
        p = (b & 3) << 4;
        groupPos = 1;
        break;
      case 1:
        base64 += table[p | (b >> 4)];
        p = (b & 15) << 2;
        groupPos = 2;
        break;
      case 2:
        base64 += table[p | (b >> 6)];
        base64 += table[b & 63];
        groupPos = 0;
        break;
    }
  }

  // add output padding
  if (groupPos) {
    base64 += table[p];
    if (pad) {
      base64 += "=";
      if (groupPos == 1) base64 += "=";
    }
  }

  return base64;
}

// lookup table from base64 character to byte
let encodeTableStd: string[] | undefined;
let encodeTableUrl: string[] | undefined;

// lookup table from base64 character *code* to byte because lookup by number is fast
let decodeTable: Record<number, number> | undefined;

function getEncodeTable(encoding: "std" | "std_raw" | "url"): string[] {
  if (!encodeTableStd) {
    encodeTableStd =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".split(
        "",
      );
    encodeTableUrl = encodeTableStd.slice(0, -2).concat("-", "_");
  }
  return encoding == "url"
    ? // biome-ignore lint/style/noNonNullAssertion: TS fails to narrow down
      encodeTableUrl!
    : encodeTableStd;
}

function getDecodeTable(): Record<number, number> {
  if (!decodeTable) {
    decodeTable = [];
    const encodeTable = getEncodeTable("std");
    for (let i = 0; i < encodeTable.length; i++)
      decodeTable[encodeTable[i].charCodeAt(0)] = i;

    // support base64url variants
    decodeTable["-".charCodeAt(0)] = encodeTable.indexOf("+");
    decodeTable["_".charCodeAt(0)] = encodeTable.indexOf("/");
  }
  return decodeTable;
}
