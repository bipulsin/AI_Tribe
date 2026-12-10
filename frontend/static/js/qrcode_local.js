/* Self-hosted ISO/IEC 18004 QR Code generator (Byte mode, Versions 1-10, EC L/M/Q/H).
 * Zero external dependencies, zero network requests.
 */
(function (global) {
  "use strict";

  // Error correction level specs: [formatBits, ecCodewordsPerBlock, numBlocks]
  // Index 1..10 corresponds to QR Version 1..10.
  var EC_TABLE = {
    L: {
      formatBits: 1,
      ecPerBlock: [0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18],
      numBlocks: [0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4],
    },
    M: {
      formatBits: 0,
      ecPerBlock: [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26],
      numBlocks: [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5],
    },
    Q: {
      formatBits: 3,
      ecPerBlock: [0, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24],
      numBlocks: [0, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8],
    },
    H: {
      formatBits: 2,
      ecPerBlock: [0, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28],
      numBlocks: [0, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8],
    },
  };

  // Alignment pattern center coordinates for versions 1..10
  var ALIGNMENT_POSITIONS = [
    [],
    [],
    [6, 18],
    [6, 22],
    [6, 26],
    [6, 30],
    [6, 34],
    [6, 22, 38],
    [6, 24, 42],
    [6, 26, 46],
    [6, 28, 50],
  ];

  function toUtf8Bytes(str) {
    if (typeof TextEncoder !== "undefined") {
      return Array.from(new TextEncoder().encode(str));
    }
    var bytes = [];
    for (var i = 0; i < str.length; i++) {
      var code = str.charCodeAt(i);
      if (code < 0x80) {
        bytes.push(code);
      } else if (code < 0x800) {
        bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
      } else {
        bytes.push(
          0xe0 | (code >> 12),
          0x80 | ((code >> 6) & 0x3f),
          0x80 | (code & 0x3f)
        );
      }
    }
    return bytes;
  }

  function getNumRawDataModules(ver) {
    var result = (16 * ver + 128) * ver + 64;
    if (ver >= 2) {
      var numAlign = Math.floor(ver / 7) + 2;
      result -= (25 * numAlign - 10) * numAlign - 55;
      if (ver >= 7) {
        result -= 36;
      }
    }
    return result;
  }

  function getNumDataCodewords(ver, ecl) {
    var spec = EC_TABLE[ecl];
    return (
      Math.floor(getNumRawDataModules(ver) / 8) -
      spec.ecPerBlock[ver] * spec.numBlocks[ver]
    );
  }

  function gfMultiply(x, y) {
    var z = 0;
    for (var i = 7; i >= 0; i--) {
      z = (z << 1) ^ ((z >>> 7) * 0x11d);
      z ^= ((y >>> i) & 1) * x;
    }
    return z;
  }

  function reedSolomonDivisor(degree) {
    var result = new Array(degree).fill(0);
    result[degree - 1] = 1;
    var root = 1;
    for (var i = 0; i < degree; i++) {
      for (var j = 0; j < result.length; j++) {
        result[j] = gfMultiply(result[j], root);
        if (j + 1 < result.length) {
          result[j] ^= result[j + 1];
        }
      }
      root = gfMultiply(root, 0x02);
    }
    return result;
  }

  function reedSolomonRemainder(data, divisor) {
    var result = new Array(divisor.length).fill(0);
    for (var i = 0; i < data.length; i++) {
      var factor = data[i] ^ result.shift();
      result.push(0);
      for (var j = 0; j < divisor.length; j++) {
        result[j] ^= gfMultiply(divisor[j], factor);
      }
    }
    return result;
  }

  function appendBits(val, len, bitBuf) {
    for (var i = len - 1; i >= 0; i--) {
      bitBuf.push((val >>> i) & 1);
    }
  }

  function selectVersion(byteLen, ecl) {
    for (var v = 1; v <= 10; v++) {
      var dataCapBits = getNumDataCodewords(v, ecl) * 8;
      var ccBits = v <= 9 ? 8 : 16;
      var neededBits = 4 + ccBits + byteLen * 8;
      if (neededBits <= dataCapBits) {
        return v;
      }
    }
    throw new Error("QR payload exceeds supported Version 1-10 capacity");
  }

  function buildCodewords(bytes, version, ecl) {
    var dataCapCodewords = getNumDataCodewords(version, ecl);
    var dataCapBits = dataCapCodewords * 8;
    var bits = [];

    // Byte mode indicator (0100)
    appendBits(0x4, 4, bits);
    // Character count indicator
    appendBits(bytes.length, version <= 9 ? 8 : 16, bits);
    // Data bytes
    for (var i = 0; i < bytes.length; i++) {
      appendBits(bytes[i], 8, bits);
    }
    // Terminator (up to 4 zero bits)
    appendBits(0, Math.min(4, dataCapBits - bits.length), bits);
    // Pad to byte boundary
    while (bits.length % 8 !== 0) {
      bits.push(0);
    }
    // Pad codewords alternating 0xEC and 0x11
    var padByte = 0xec;
    while (bits.length < dataCapBits) {
      appendBits(padByte, 8, bits);
      padByte = padByte === 0xec ? 0x11 : 0xec;
    }

    var dataCodewords = new Array(dataCapCodewords).fill(0);
    for (var b = 0; b < bits.length; b++) {
      dataCodewords[b >>> 3] |= bits[b] << (7 - (b & 7));
    }

    // Split into blocks and compute Reed-Solomon EC codewords
    var spec = EC_TABLE[ecl];
    var numBlocks = spec.numBlocks[version];
    var ecLen = spec.ecPerBlock[version];
    var rawCodewords = Math.floor(getNumRawDataModules(version) / 8);
    var numShortBlocks = numBlocks - (rawCodewords % numBlocks);
    var shortBlockLen = Math.floor(rawCodewords / numBlocks);

    var blocks = [];
    var rsDiv = reedSolomonDivisor(ecLen);
    var k = 0;
    for (var blk = 0; blk < numBlocks; blk++) {
      var datLen = shortBlockLen - ecLen + (blk < numShortBlocks ? 0 : 1);
      var dat = dataCodewords.slice(k, k + datLen);
      k += datLen;
      var ecc = reedSolomonRemainder(dat, rsDiv);
      if (blk < numShortBlocks) {
        dat.push(0);
      }
      blocks.push(dat.concat(ecc));
    }

    // Interleave blocks
    var result = [];
    for (var idx = 0; idx < blocks[0].length; idx++) {
      for (var j = 0; j < blocks.length; j++) {
        if (idx !== shortBlockLen - ecLen || j >= numShortBlocks) {
          result.push(blocks[j][idx]);
        }
      }
    }
    return result;
  }

  function createEmptyGrid(size) {
    var grid = new Array(size);
    for (var y = 0; y < size; y++) {
      grid[y] = new Array(size).fill(false);
    }
    return grid;
  }

  function drawFunctionPatterns(version, modules, isFunction) {
    var size = version * 4 + 17;

    function setFunc(x, y, isDark) {
      modules[y][x] = isDark;
      isFunction[y][x] = true;
    }

    // Timing patterns
    for (var i = 0; i < size; i++) {
      setFunc(6, i, i % 2 === 0);
      setFunc(i, 6, i % 2 === 0);
    }

    // Finder patterns + separators
    function drawFinder(cx, cy) {
      for (var dy = -4; dy <= 4; dy++) {
        for (var dx = -4; dx <= 4; dx++) {
          var dist = Math.max(Math.abs(dx), Math.abs(dy));
          var xx = cx + dx;
          var yy = cy + dy;
          if (xx >= 0 && xx < size && yy >= 0 && yy < size) {
            setFunc(xx, yy, dist !== 2 && dist !== 4);
          }
        }
      }
    }

    drawFinder(3, 3);
    drawFinder(size - 4, 3);
    drawFinder(3, size - 4);

    // Alignment patterns
    var alignPos = ALIGNMENT_POSITIONS[version];
    var numAlign = alignPos.length;
    for (var a = 0; a < numAlign; a++) {
      for (var b = 0; b < numAlign; b++) {
        if (
          (a === 0 && b === 0) ||
          (a === 0 && b === numAlign - 1) ||
          (a === numAlign - 1 && b === 0)
        ) {
          continue;
        }
        var ax = alignPos[a];
        var ay = alignPos[b];
        for (var dy = -2; dy <= 2; dy++) {
          for (var dx = -2; dx <= 2; dx++) {
            setFunc(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
          }
        }
      }
    }

    // Reserve format info modules (drawn with actual bits later)
    drawFormatBits(version, "M", 0, modules, isFunction);
    // Draw version info (versions >= 7)
    drawVersionBits(version, modules, isFunction);
  }

  function drawFormatBits(version, ecl, mask, modules, isFunction) {
    var size = version * 4 + 17;
    var data = (EC_TABLE[ecl].formatBits << 3) | mask;
    var rem = data;
    for (var i = 0; i < 10; i++) {
      rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    }
    var bits = ((data << 10) | rem) ^ 0x5412;

    function setFunc(x, y, isDark) {
      modules[y][x] = isDark;
      isFunction[y][x] = true;
    }

    for (var j = 0; j <= 5; j++) {
      setFunc(8, j, ((bits >>> j) & 1) !== 0);
    }
    setFunc(8, 7, ((bits >>> 6) & 1) !== 0);
    setFunc(8, 8, ((bits >>> 7) & 1) !== 0);
    setFunc(7, 8, ((bits >>> 8) & 1) !== 0);
    for (var k = 9; k < 15; k++) {
      setFunc(14 - k, 8, ((bits >>> k) & 1) !== 0);
    }

    for (var m = 0; m < 8; m++) {
      setFunc(size - 1 - m, 8, ((bits >>> m) & 1) !== 0);
    }
    for (var n = 8; n < 15; n++) {
      setFunc(8, size - 15 + n, ((bits >>> n) & 1) !== 0);
    }
    setFunc(8, size - 8, true); // Dark module
  }

  function drawVersionBits(version, modules, isFunction) {
    if (version < 7) return;
    var size = version * 4 + 17;
    var rem = version;
    for (var i = 0; i < 12; i++) {
      rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    }
    var bits = (version << 12) | rem;
    for (var j = 0; j < 18; j++) {
      var bit = ((bits >>> j) & 1) !== 0;
      var a = size - 11 + (j % 3);
      var b = Math.floor(j / 3);
      modules[b][a] = bit;
      isFunction[b][a] = true;
      modules[a][b] = bit;
      isFunction[a][b] = true;
    }
  }

  function drawCodewords(codewords, modules, isFunction) {
    var size = modules.length;
    var bitIdx = 0;
    for (var right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (var vert = 0; vert < size; vert++) {
        for (var j = 0; j < 2; j++) {
          var x = right - j;
          var upward = ((right + 1) & 2) === 0;
          var y = upward ? size - 1 - vert : vert;
          if (!isFunction[y][x] && bitIdx < codewords.length * 8) {
            modules[y][x] = ((codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) !== 0;
            bitIdx++;
          }
        }
      }
    }
  }

  function applyMask(mask, modules, isFunction) {
    var size = modules.length;
    for (var y = 0; y < size; y++) {
      for (var x = 0; x < size; x++) {
        if (isFunction[y][x]) continue;
        var invert = false;
        switch (mask) {
          case 0: invert = (x + y) % 2 === 0; break;
          case 1: invert = y % 2 === 0; break;
          case 2: invert = x % 3 === 0; break;
          case 3: invert = (x + y) % 3 === 0; break;
          case 4: invert = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0; break;
          case 5: invert = ((x * y) % 2) + ((x * y) % 3) === 0; break;
          case 6: invert = (((x * y) % 2) + ((x * y) % 3)) % 2 === 0; break;
          case 7: invert = (((x + y) % 2) + ((x * y) % 3)) % 2 === 0; break;
        }
        if (invert) {
          modules[y][x] = !modules[y][x];
        }
      }
    }
  }

  function finderPenaltyCountPatterns(runHistory) {
    var n = runHistory[1];
    var core =
      n > 0 &&
      runHistory[2] === n &&
      runHistory[3] === n * 3 &&
      runHistory[4] === n &&
      runHistory[5] === n;
    return (
      (core && runHistory[0] >= n * 4 && runHistory[6] >= n ? 1 : 0) +
      (core && runHistory[6] >= n * 4 && runHistory[0] >= n ? 1 : 0)
    );
  }

  function finderPenaltyTerminateAndCount(currentRunColor, currentRunLength, runHistory) {
    if (currentRunColor) {
      runHistory.pop();
      runHistory.unshift(currentRunLength);
      currentRunLength = 0;
    }
    currentRunLength += 0;
    runHistory.pop();
    runHistory.unshift(currentRunLength);
    return finderPenaltyCountPatterns(runHistory);
  }

  function computePenaltyScore(modules) {
    var size = modules.length;
    var result = 0;

    // Rule 1 & Rule 3: horizontal runs
    for (var y = 0; y < size; y++) {
      var runColor = false;
      var runX = 0;
      var runHistory = [0, 0, 0, 0, 0, 0, 0];
      for (var x = 0; x < size; x++) {
        if (modules[y][x] === runColor) {
          runX++;
          if (runX === 5) result += 3;
          else if (runX > 5) result++;
        } else {
          runHistory.pop();
          runHistory.unshift(runX);
          if (!runColor) {
            result += finderPenaltyCountPatterns(runHistory) * 40;
          }
          runColor = modules[y][x];
          runX = 1;
        }
      }
      result += finderPenaltyTerminateAndCount(runColor, runX, runHistory) * 40;
    }

    // Rule 1 & Rule 3: vertical runs
    for (var vx = 0; vx < size; vx++) {
      var vRunColor = false;
      var runY = 0;
      var vHistory = [0, 0, 0, 0, 0, 0, 0];
      for (var vy = 0; vy < size; vy++) {
        if (modules[vy][vx] === vRunColor) {
          runY++;
          if (runY === 5) result += 3;
          else if (runY > 5) result++;
        } else {
          vHistory.pop();
          vHistory.unshift(runY);
          if (!vRunColor) {
            result += finderPenaltyCountPatterns(vHistory) * 40;
          }
          vRunColor = modules[vy][vx];
          runY = 1;
        }
      }
      result += finderPenaltyTerminateAndCount(vRunColor, runY, vHistory) * 40;
    }

    // Rule 2: 2x2 blocks
    for (var by = 0; by < size - 1; by++) {
      for (var bx = 0; bx < size - 1; bx++) {
        var c = modules[by][bx];
        if (c === modules[by][bx + 1] && c === modules[by + 1][bx] && c === modules[by + 1][bx + 1]) {
          result += 3;
        }
      }
    }

    // Rule 4: dark module balance
    var dark = 0;
    for (var dy = 0; dy < size; dy++) {
      for (var dx = 0; dx < size; dx++) {
        if (modules[dy][dx]) dark++;
      }
    }
    var total = size * size;
    var k = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1;
    result += Math.max(0, k) * 10;

    return result;
  }

  function createMatrix(text, ecLevel) {
    var ecl = (ecLevel || "H").toUpperCase();
    if (!EC_TABLE[ecl]) {
      throw new Error("Unsupported EC level: " + ecl);
    }
    var bytes = toUtf8Bytes(String(text));
    var version = selectVersion(bytes.length, ecl);
    var size = version * 4 + 17;
    var codewords = buildCodewords(bytes, version, ecl);

    var modules = createEmptyGrid(size);
    var isFunction = createEmptyGrid(size);
    drawFunctionPatterns(version, modules, isFunction);
    drawCodewords(codewords, modules, isFunction);

    // Choose lowest-penalty mask (0..7)
    var bestMask = 0;
    var minPenalty = Infinity;
    for (var mask = 0; mask < 8; mask++) {
      applyMask(mask, modules, isFunction);
      drawFormatBits(version, ecl, mask, modules, isFunction);
      var penalty = computePenaltyScore(modules);
      if (penalty < minPenalty) {
        bestMask = mask;
        minPenalty = penalty;
      }
      applyMask(mask, modules, isFunction); // Undo
    }

    applyMask(bestMask, modules, isFunction);
    drawFormatBits(version, ecl, bestMask, modules, isFunction);

    return {
      version: version,
      size: size,
      ecLevel: ecl,
      mask: bestMask,
      modules: modules,
    };
  }

  function drawMatrixToCanvas(canvas, qr, options) {
    var opts = options || {};
    var cssSize = opts.size || 240;
    var quietZone = typeof opts.quietZone === "number" ? opts.quietZone : 4;
    var darkColor = opts.darkColor || "#0B1F3A";
    var lightColor = opts.lightColor || "#FFFFFF";
    var dpr = opts.dpr || (typeof window !== "undefined" ? Math.max(window.devicePixelRatio || 1, 2) : 2);

    var totalModules = qr.size + quietZone * 2;
    var pixelSize = Math.ceil(cssSize * dpr);
    // Align to integer module size for razor-sharp edges
    var modulePx = Math.max(1, Math.floor(pixelSize / totalModules));
    var actualPx = modulePx * totalModules;

    canvas.width = actualPx;
    canvas.height = actualPx;
    if (opts.applyCssSize !== false && canvas.style) {
      canvas.style.width = cssSize + "px";
      canvas.style.height = cssSize + "px";
    }

    var ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = lightColor;
    ctx.fillRect(0, 0, actualPx, actualPx);

    ctx.fillStyle = darkColor;
    for (var y = 0; y < qr.size; y++) {
      for (var x = 0; x < qr.size; x++) {
        if (qr.modules[y][x]) {
          ctx.fillRect(
            (x + quietZone) * modulePx,
            (y + quietZone) * modulePx,
            modulePx,
            modulePx
          );
        }
      }
    }
    return qr;
  }

  function renderToCanvas(canvas, text, options) {
    var opts = options || {};
    var qr = createMatrix(text, opts.ecLevel || "H");
    return drawMatrixToCanvas(canvas, qr, opts);
  }

  function createDownloadDataUrl(text, options) {
    var opts = options || {};
    var qr = createMatrix(text, opts.ecLevel || "H");
    var exportSize = opts.exportSize || 1024;
    var quietZone = typeof opts.quietZone === "number" ? opts.quietZone : 4;
    var totalModules = qr.size + quietZone * 2;
    var modulePx = Math.max(4, Math.floor(exportSize / totalModules));
    var actualPx = modulePx * totalModules;

    var offscreen = document.createElement("canvas");
    offscreen.width = actualPx;
    offscreen.height = actualPx;

    var ctx = offscreen.getContext("2d");
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = opts.lightColor || "#FFFFFF";
    ctx.fillRect(0, 0, actualPx, actualPx);

    ctx.fillStyle = opts.darkColor || "#000000";
    for (var y = 0; y < qr.size; y++) {
      for (var x = 0; x < qr.size; x++) {
        if (qr.modules[y][x]) {
          ctx.fillRect(
            (x + quietZone) * modulePx,
            (y + quietZone) * modulePx,
            modulePx,
            modulePx
          );
        }
      }
    }
    return offscreen.toDataURL("image/png");
  }

  var api = {
    createMatrix: createMatrix,
    renderToCanvas: renderToCanvas,
    createDownloadDataUrl: createDownloadDataUrl,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  global.LocalQRCode = api;
})(typeof window !== "undefined" ? window : globalThis);
