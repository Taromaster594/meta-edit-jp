"use strict";
/* PDF metadata read/write via incremental update — Java版 PdfEditor のJS移植。
   元バイト列は一切変更せず、末尾に新しい Info辞書・XMP・カタログと xref/trailer を追記。
   対応: 従来型 xref テーブル。非対応: 暗号化PDF / xrefストリーム形式。 */
(function (global) {
  const LATIN = "latin1";
  function latin(bytes) {
    let s = "";
    const CH = 32768;
    for (let i = 0; i < bytes.length; i += CH)
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    return s;
  }
  function toBytes(s) {
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xFF;
    return out;
  }
  function emptyPdfMeta() {
    return { title: "", author: "", subject: "", keywords: "", creator: "", producer: "",
      creationMs: -1, modMs: -1, hasInfo: false, hasXmp: false, xmpCreatorTool: "",
      xmpCreateMs: -1, xmpModifyMs: -1 };
  }
  function skipLiteralString(s, start) {
    let i = start + 1, depth = 1;
    while (i < s.length && depth > 0) {
      const c = s.charAt(i);
      if (c === "\\") { i += 2; continue; }
      if (c === "(") depth++;
      else if (c === ")") depth--;
      i++;
    }
    return i;
  }
  function extractDict(body) {
    const start = body.indexOf("<<");
    if (start < 0) return null;
    let depth = 0, i = start;
    while (i < body.length - 1) {
      const c = body.charAt(i);
      if (c === "(") { i = skipLiteralString(body, i); continue; }
      if (c === "<" && body.charAt(i + 1) === "<") { depth++; i += 2; continue; }
      if (c === ">" && body.charAt(i + 1) === ">") {
        depth--; i += 2;
        if (depth === 0) return body.substring(start, i);
        continue;
      }
      i++;
    }
    return null;
  }
  function objectBody(s, st, objNum) {
    const off = st.offsets[objNum];
    if (off == null) return null;
    const start = off;
    const endObj = s.indexOf("endobj", start);
    if (endObj < 0) return null;
    const headEnd = s.indexOf("obj", start);
    if (headEnd < 0 || headEnd > endObj) return null;
    return s.substring(headEnd + 3, endObj);
  }
  function analyze(pdfBytes) {
    const st = { supported: true, unsupportedReason: "", encrypted: false, size: 0,
      rootObj: -1, infoObj: -1, metadataObj: -1, prevXref: -1, trailerId: "",
      offsets: {}, catalogDict: "", infoDictRaw: "" };
    const s = latin(pdfBytes);
    if (!s.startsWith("%PDF-")) { st.supported = false; st.unsupportedReason = "PDFヘッダ (%PDF-) がありません"; return st; }
    const sx = s.lastIndexOf("startxref");
    if (sx < 0) { st.supported = false; st.unsupportedReason = "startxref が見つかりません"; return st; }
    const m = /startxref\s*(\d+)/.exec(s.substring(sx));
    if (!m) { st.supported = false; st.unsupportedReason = "startxref の値が読めません"; return st; }
    st.prevXref = parseInt(m[1], 10);
    let xrefPos = st.prevXref, guard = 0;
    const trailerKeys = {};
    while (xrefPos >= 0 && guard++ < 30) {
      if (xrefPos + 4 > s.length || !s.startsWith("xref", xrefPos)
          || (xrefPos + 4 < s.length && /[A-Za-z]/.test(s.charAt(xrefPos + 4)))) {
        st.supported = false;
        st.unsupportedReason = "xrefストリーム形式のPDFは未対応です (従来型xrefのPDFのみ対応)";
        return st;
      }
      const trailerIdx = s.indexOf("trailer", xrefPos);
      if (trailerIdx < 0) { st.supported = false; st.unsupportedReason = "trailer が見つかりません"; return st; }
      const tablePart = s.substring(xrefPos + 4, trailerIdx);
      const secRe = /^(\d+)\s+(\d+)\s*$/gm;
      const sections = []; let sm;
      while ((sm = secRe.exec(tablePart)) !== null)
        sections.push({ start: parseInt(sm[1], 10), count: parseInt(sm[2], 10), end: secRe.lastIndex });
      for (const sec of sections) {
        let pos = sec.end;
        for (let k = 0; k < sec.count; k++) {
          const line = /(\d{10})\s+(\d{5})\s+([nf])/.exec(tablePart.substring(pos));
          if (!line || line.index > 2) break;
          if (line[3] === "n" && st.offsets[sec.start + k] == null)
            st.offsets[sec.start + k] = parseInt(line[1], 10);
          pos += line.index + line[0].length;
        }
      }
      const trailerDict = extractDict(s.substring(trailerIdx));
      if (trailerDict != null) {
        const kvRe = /\/(Size|Root|Info|Prev|Encrypt|ID)\s+((?:\d+\s+\d+\s+R)|(?:\d+)|(?:\[[^\]]*\]))/g;
        let kv;
        while ((kv = kvRe.exec(trailerDict)) !== null)
          if (trailerKeys[kv[1]] == null) trailerKeys[kv[1]] = kv[2].trim();
      }
      const pm = trailerDict ? /\/Prev\s+(\d+)/.exec(trailerDict) : null;
      xrefPos = pm ? parseInt(pm[1], 10) : -1;
    }
    if (trailerKeys.Size != null) st.size = parseInt(trailerKeys.Size, 10);
    if (trailerKeys.Root != null) { const r = /(\d+)/.exec(trailerKeys.Root); if (r) st.rootObj = parseInt(r[1], 10); }
    if (trailerKeys.Info != null) { const r = /(\d+)/.exec(trailerKeys.Info); if (r) st.infoObj = parseInt(r[1], 10); }
    if (trailerKeys.ID != null) st.trailerId = trailerKeys.ID;
    if (trailerKeys.Encrypt != null) {
      st.encrypted = true; st.supported = false;
      st.unsupportedReason = "暗号化されたPDFは編集できません"; return st;
    }
    if (st.rootObj < 0) { st.supported = false; st.unsupportedReason = "カタログ (/Root) が見つかりません"; return st; }
    if (st.size === 0) {
      let max = 0; for (const k in st.offsets) max = Math.max(max, parseInt(k, 10));
      st.size = max + 1;
    }
    const catBody = objectBody(s, st, st.rootObj);
    if (catBody == null) {
      st.supported = false;
      st.unsupportedReason = "カタログオブジェクトが読めません (オブジェクトストリーム内にある可能性があります)";
      return st;
    }
    st.catalogDict = extractDict(catBody);
    if (st.catalogDict == null) { st.supported = false; st.unsupportedReason = "カタログ辞書が読めません"; return st; }
    const mm = /\/Metadata\s+(\d+)\s+\d+\s+R/.exec(st.catalogDict);
    if (mm) st.metadataObj = parseInt(mm[1], 10);
    if (st.infoObj >= 0) {
      const infoBody = objectBody(s, st, st.infoObj);
      if (infoBody != null) { const d = extractDict(infoBody); if (d != null) st.infoDictRaw = d; }
    }
    st._s = s;
    return st;
  }
  function decodeStringBytes(token) {
    token = token.trim();
    if (token.startsWith("<") && !token.startsWith("<<")) {
      let hex = token.substring(1, token.length - 1).replace(/\s/g, "");
      if (hex.length % 2 === 1) hex += "0";
      const out = new Uint8Array(hex.length / 2);
      for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substring(i * 2, i * 2 + 2), 16);
      return out;
    }
    if (token.startsWith("(")) {
      const out = [];
      let i = 1, depth = 1;
      while (i < token.length && depth > 0) {
        const c = token.charAt(i);
        if (c === "\\" && i + 1 < token.length) {
          const n = token.charAt(i + 1);
          if (n >= "0" && n <= "7") {
            let j = i + 1, val = 0, cnt = 0;
            while (j < token.length && cnt < 3 && token.charAt(j) >= "0" && token.charAt(j) <= "7") {
              val = val * 8 + (token.charCodeAt(j) - 48); j++; cnt++;
            }
            out.push(val); i = j; continue;
          }
          switch (n) {
            case "n": out.push(10); break; case "r": out.push(13); break;
            case "t": out.push(9); break; case "b": out.push(8); break;
            case "f": out.push(12); break; case "(": out.push(40); break;
            case ")": out.push(41); break; case "\\": out.push(92); break;
            case "\n": break; case "\r": break;
            default: out.push(n.charCodeAt(0) & 0xFF); break;
          }
          i += 2; continue;
        }
        if (c === "(") depth++;
        if (c === ")") { depth--; if (depth === 0) { i++; break; } }
        out.push(c.charCodeAt(0) & 0xFF); i++;
      }
      return new Uint8Array(out);
    }
    return new Uint8Array(0);
  }
  function bytesToText(b) {
    if (b.length >= 2 && b[0] === 0xFE && b[1] === 0xFF) {
      let s = "";
      for (let i = 2; i + 1 < b.length; i += 2) s += String.fromCharCode((b[i] << 8) | b[i + 1]);
      return s;
    }
    if (b.length >= 2 && b[0] === 0xFF && b[1] === 0xFE) {
      let s = "";
      for (let i = 2; i + 1 < b.length; i += 2) s += String.fromCharCode(b[i] | (b[i + 1] << 8));
      return s;
    }
    return latin(b);
  }
  function encodeStringToken(text) {
    let ascii = true;
    for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) > 0x7E) { ascii = false; break; }
    if (ascii) return "(" + text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)") + ")";
    let sb = "<FEFF";
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      sb += ((code >> 8) & 0xFF).toString(16).toUpperCase().padStart(2, "0")
          + (code & 0xFF).toString(16).toUpperCase().padStart(2, "0");
    }
    return sb + ">";
  }
  function infoValue(dict, key) {
    if (!dict) return "";
    const m = new RegExp("/" + key + "\\s*(\\((?:\\\\.|[^()\\\\])*\\)|<[0-9A-Fa-f\\s]*>)").exec(dict);
    if (m) return bytesToText(decodeStringBytes(m[1]));
    return "";
  }
  function pad2(n) { return String(n).padStart(2, "0"); }
  function parsePdfDate(v) {
    if (v == null) return -1;
    const m = /D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?\s*(Z|[+-]\d{2}'\d{2}')?/.exec(v.trim());
    if (!m) return -1;
    const y = +m[1], mo = m[2] ? +m[2] : 1, d = m[3] ? +m[3] : 1,
          h = m[4] ? +m[4] : 0, mi = m[5] ? +m[5] : 0, sec = m[6] ? +m[6] : 0;
    let offMin = 0;
    const tz = m[7];
    if (tz && tz !== "Z") {
      const sign = tz.startsWith("-") ? -1 : 1;
      offMin = sign * (parseInt(tz.substring(1, 3), 10) * 60 + parseInt(tz.substring(4, 6), 10));
    }
    return Date.UTC(y, mo - 1, d, h, mi, sec) - offMin * 60000;
  }
  function formatPdfDate(ms, offMin) {
    const d = new Date(ms + offMin * 60000);
    const base = d.getUTCFullYear() + pad2(d.getUTCMonth() + 1) + pad2(d.getUTCDate())
      + pad2(d.getUTCHours()) + pad2(d.getUTCMinutes()) + pad2(d.getUTCSeconds());
    const sign = offMin < 0 ? "-" : "+";
    const abs = Math.abs(offMin);
    return "D:" + base + sign + pad2(Math.floor(abs / 60)) + "'" + pad2(abs % 60) + "'";
  }
  function parseXmpDate(v) {
    if (!v) return -1;
    const t = Date.parse(v.trim());
    return Number.isNaN(t) ? -1 : t;
  }
  function formatXmpDate(ms, offMin) {
    const d = new Date(ms + offMin * 60000);
    const base = d.getUTCFullYear() + "-" + pad2(d.getUTCMonth() + 1) + "-" + pad2(d.getUTCDate())
      + "T" + pad2(d.getUTCHours()) + ":" + pad2(d.getUTCMinutes()) + ":" + pad2(d.getUTCSeconds());
    if (offMin === 0) return base + "Z";
    const sign = offMin < 0 ? "-" : "+";
    const abs = Math.abs(offMin);
    return base + sign + pad2(Math.floor(abs / 60)) + ":" + pad2(abs % 60);
  }
  async function streamBytes(body) {
    const si = body.indexOf("stream");
    if (si < 0) return null;
    let dataStart = si + 6;
    if (body.startsWith("\r\n", dataStart)) dataStart += 2;
    else if (body.startsWith("\n", dataStart) || body.startsWith("\r", dataStart)) dataStart += 1;
    const dataEnd = body.indexOf("endstream", dataStart);
    if (dataEnd < 0) return null;
    let end = dataEnd;
    if (end > dataStart && body.charAt(end - 1) === "\n") end--;
    if (end > dataStart && body.charAt(end - 1) === "\r") end--;
    const raw = toBytes(body.substring(dataStart, end));
    if (body.includes("/FlateDecode")) {
      try {
        const ds = new DecompressionStream("deflate");
        const w = ds.writable.getWriter(); w.write(raw); w.close();
        return new Uint8Array(await new Response(ds.readable).arrayBuffer());
      } catch (e) { return null; }
    }
    return raw;
  }
  function xmpTag(xml, tag) {
    if (xml == null) return "";
    const q = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    let m = new RegExp("<" + q + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + q + ">").exec(xml);
    if (m) return m[1].trim();
    m = new RegExp("<" + q + ">\\s*<rdf:(?:Alt|Seq)>\\s*<rdf:li[^>]*>([\\s\\S]*?)</rdf:li>").exec(xml);
    if (m) return m[1].trim();
    return "";
  }
  async function parse(pdfBytes) {
    const st = analyze(pdfBytes);
    if (!st.supported) throw new Error(st.unsupportedReason);
    const meta = emptyPdfMeta();
    const s = st._s;
    if (st.infoObj >= 0 && st.infoDictRaw) {
      meta.hasInfo = true;
      meta.title = infoValue(st.infoDictRaw, "Title");
      meta.author = infoValue(st.infoDictRaw, "Author");
      meta.subject = infoValue(st.infoDictRaw, "Subject");
      meta.keywords = infoValue(st.infoDictRaw, "Keywords");
      meta.creator = infoValue(st.infoDictRaw, "Creator");
      meta.producer = infoValue(st.infoDictRaw, "Producer");
      meta.creationMs = parsePdfDate(infoValue(st.infoDictRaw, "CreationDate"));
      meta.modMs = parsePdfDate(infoValue(st.infoDictRaw, "ModDate"));
    }
    if (st.metadataObj >= 0) {
      const body = objectBody(s, st, st.metadataObj);
      if (body != null) {
        const xb = await streamBytes(body);
        if (xb != null) {
          const xml = new TextDecoder("utf-8").decode(xb);
          meta.hasXmp = true;
          meta.xmpCreatorTool = xmpTag(xml, "xmp:CreatorTool");
          meta.xmpCreateMs = parseXmpDate(xmpTag(xml, "xmp:CreateDate"));
          meta.xmpModifyMs = parseXmpDate(xmpTag(xml, "xmp:ModifyDate"));
          if (!meta.title) meta.title = xmpTag(xml, "dc:title");
          if (!meta.author) meta.author = xmpTag(xml, "dc:creator");
          if (!meta.subject) meta.subject = xmpTag(xml, "dc:description");
          if (!meta.keywords) meta.keywords = xmpTag(xml, "pdf:Keywords");
          if (!meta.producer) meta.producer = xmpTag(xml, "pdf:Producer");
          if (!meta.creator) meta.creator = meta.xmpCreatorTool;
          if (meta.creationMs < 0) meta.creationMs = meta.xmpCreateMs;
          if (meta.modMs < 0) meta.modMs = meta.xmpModifyMs;
        }
      }
    }
    return meta;
  }
  function escapeXml(s) { return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
  function buildXmp(m, offMin) {
    let sb = '<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>\n';
    sb += '<x:xmpmeta xmlns:x="adobe:ns:meta/">\n';
    sb += ' <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">\n';
    sb += '  <rdf:Description rdf:about=""'
      + ' xmlns:dc="http://purl.org/dc/elements/1.1/"'
      + ' xmlns:xmp="http://ns.adobe.com/xap/1.0/"'
      + ' xmlns:pdf="http://ns.adobe.com/pdf/1.3/"'
      + ' xmlns:xmpMM="http://ns.adobe.com/xap/1.0/mm/">\n';
    if (m.title) sb += '   <dc:title><rdf:Alt><rdf:li xml:lang="x-default">' + escapeXml(m.title) + "</rdf:li></rdf:Alt></dc:title>\n";
    if (m.author) sb += "   <dc:creator><rdf:Seq><rdf:li>" + escapeXml(m.author) + "</rdf:li></rdf:Seq></dc:creator>\n";
    if (m.subject) sb += '   <dc:description><rdf:Alt><rdf:li xml:lang="x-default">' + escapeXml(m.subject) + "</rdf:li></rdf:Alt></dc:description>\n";
    if (m.keywords) sb += "   <pdf:Keywords>" + escapeXml(m.keywords) + "</pdf:Keywords>\n";
    if (m.producer) sb += "   <pdf:Producer>" + escapeXml(m.producer) + "</pdf:Producer>\n";
    if (m.creator) sb += "   <xmp:CreatorTool>" + escapeXml(m.creator) + "</xmp:CreatorTool>\n";
    if (m.creationMs >= 0) sb += "   <xmp:CreateDate>" + formatXmpDate(m.creationMs, offMin) + "</xmp:CreateDate>\n";
    if (m.modMs >= 0) {
      sb += "   <xmp:ModifyDate>" + formatXmpDate(m.modMs, offMin) + "</xmp:ModifyDate>\n";
      sb += "   <xmp:MetadataDate>" + formatXmpDate(m.modMs, offMin) + "</xmp:MetadataDate>\n";
    }
    sb += "  </rdf:Description>\n </rdf:RDF>\n</x:xmpmeta>\n";
    sb += '<?xpacket end="w"?>';
    return sb;
  }
  function buildInfoDict(m, offMin, origDict) {
    let sb = "<<";
    if (m.title) sb += " /Title " + encodeStringToken(m.title);
    if (m.author) sb += " /Author " + encodeStringToken(m.author);
    if (m.subject) sb += " /Subject " + encodeStringToken(m.subject);
    if (m.keywords) sb += " /Keywords " + encodeStringToken(m.keywords);
    if (m.creator) sb += " /Creator " + encodeStringToken(m.creator);
    if (m.producer) sb += " /Producer " + encodeStringToken(m.producer);
    if (m.creationMs >= 0) sb += " /CreationDate " + encodeStringToken(formatPdfDate(m.creationMs, offMin));
    if (m.modMs >= 0) sb += " /ModDate " + encodeStringToken(formatPdfDate(m.modMs, offMin));
    let trapped = "/False";
    if (origDict) { const tm = /\/Trapped\s*\/(True|False|Unknown)/.exec(origDict); if (tm) trapped = "/" + tm[1]; }
    sb += " /Trapped " + trapped + " >>";
    return sb;
  }
  function apply(pdfBytes, m, offMin) {
    const st = analyze(pdfBytes);
    if (!st.supported) throw new Error(st.unsupportedReason);
    let infoObj = st.infoObj, metaObj = st.metadataObj, nextObj = st.size;
    if (infoObj < 0) infoObj = nextObj++;
    if (metaObj < 0) metaObj = nextObj++;
    const newSize = nextObj;
    let cat = st.catalogDict;
    if (/\/Metadata\s+\d+\s+\d+\s+R/.test(cat)) {
      cat = cat.replace(/\/Metadata\s+\d+\s+\d+\s+R/, "/Metadata " + metaObj + " 0 R");
    } else {
      const close = cat.lastIndexOf(">>");
      cat = cat.substring(0, close) + " /Metadata " + metaObj + " 0 R " + cat.substring(close);
    }
    const infoDict = buildInfoDict(m, offMin, st.infoDictRaw);
    const xmpBytes = new TextEncoder().encode(buildXmp(m, offMin));
    const parts = [pdfBytes];
    let size = pdfBytes.length;
    if (size === 0 || pdfBytes[size - 1] !== 0x0A) { parts.push(toBytes("\n")); size += 1; }
    const newOffsets = {};
    function pushStr(str) { const b = toBytes(str); parts.push(b); size += b.length; }
    newOffsets[infoObj] = size;
    pushStr(infoObj + " 0 obj\n" + infoDict + "\nendobj\n");
    newOffsets[metaObj] = size;
    pushStr(metaObj + " 0 obj\n<< /Type /Metadata /Subtype /XML /Length " + xmpBytes.length + " >>\nstream\n");
    parts.push(xmpBytes); size += xmpBytes.length;
    pushStr("\nendstream\nendobj\n");
    newOffsets[st.rootObj] = size;
    pushStr(st.rootObj + " 0 obj\n" + cat + "\nendobj\n");
    const xrefStart = size;
    let xref = "xref\n";
    const keys = Object.keys(newOffsets).map(Number).sort((a, b) => a - b);
    for (const k of keys) {
      xref += k + " 1\n";
      xref += String(newOffsets[k]).padStart(10, "0") + " 00000 n \n";
    }
    xref += "trailer\n<< /Size " + newSize + " /Root " + st.rootObj + " 0 R"
      + " /Info " + infoObj + " 0 R" + " /Prev " + st.prevXref;
    if (st.trailerId) xref += " /ID " + st.trailerId;
    xref += " >>\nstartxref\n" + xrefStart + "\n%%EOF\n";
    pushStr(xref);
    let total = 0; for (const p of parts) total += p.length;
    const out = new Uint8Array(total); let pos = 0;
    for (const p of parts) { out.set(p, pos); pos += p.length; }
    return out;
  }
  function check(m) {
    const warns = [];
    if (m.creationMs > 0 && m.modMs > 0 && m.creationMs > m.modMs)
      warns.push("作成日時が更新日時より後になっています");
    if (m.creationMs > 0 && m.modMs > 0) {
      const elapsedMin = Math.floor((m.modMs - m.creationMs) / 60000);
      if (elapsedMin > 24 * 60)
        warns.push("作成〜更新が24時間を超えています (テンプレ流用等ではあり得ますが要確認)");
      else if (elapsedMin >= 0 && elapsedMin < 5)
        warns.push("作成〜更新が " + elapsedMin + "分 しかありません (短時間生成に見えます)");
    }
    if (!m.author) warns.push("著者 (Author) が空です");
    const traces = (m.creator + " " + m.producer).toLowerCase();
    const bad = ["reportlab", "itext", "python", "libreoffice", "openpyxl", "pdfkit", "wkhtmltopdf", "weasyprint", "fpdf", "tcpdf", "apache pdfbox", "skia"];
    for (const b of bad) if (traces.includes(b))
      warns.push("作成ツール/Producer にスクリプト・代替ソフトの痕跡があります: " + b);
    if (m.hasXmp && m.xmpCreateMs > 0 && m.creationMs > 0 && m.xmpCreateMs !== m.creationMs)
      warns.push("元のXMP作成日時とInfo作成日時がずれていました (書き出し時にXMPも同じ値へそろえます)");
    return warns;
  }
  global.PdfEdit = { parse, apply, check, emptyPdfMeta, analyze };
})(typeof window !== "undefined" ? window : globalThis);
