"use strict";
/* docx / xlsx (OOXML) metadata read/write — Java版 MetaEditor のJS移植。
   docProps/core.xml + docProps/app.xml を書き換え、それ以外のエントリはバイト同一で保持。
   ZIPエントリ時刻は更新日時に統一。 */
(function (global) {
  const enc = new TextEncoder(), dec = new TextDecoder("utf-8");
  function escapeXml(s) {
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&apos;");
  }
  function unescapeXml(s) {
    return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  }
  function getTag(xml, tag) {
    if (xml == null) return null;
    const q = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    let m = new RegExp("<" + q + "(?:\\s[^>]*)?>([\\s\\S]*?)</" + q + ">").exec(xml);
    if (m) return unescapeXml(m[1].trim());
    if (new RegExp("<" + q + "(?:\\s[^>]*)?/>").test(xml)) return "";
    return null;
  }
  function setTag(xml, tag, value, closingTag, attrs) {
    const q = tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const attrStr = attrs ? " " + attrs : "";
    const p = new RegExp("<" + q + "(?:\\s[^>]*)?>[\\s\\S]*?</" + q + ">");
    if (value == null) {
      let r = xml.replace(p, "");
      r = r.replace(new RegExp("<" + q + "(?:\\s[^>]*)?/>", "g"), "");
      return r;
    }
    const replacement = "<" + tag + attrStr + ">" + escapeXml(value) + "</" + tag + ">";
    if (p.test(xml)) return xml.replace(p, replacement);
    const self = new RegExp("<" + q + "(?:\\s[^>]*)?/>");
    if (self.test(xml)) return xml.replace(self, replacement);
    const idx = xml.indexOf(closingTag);
    if (idx >= 0) return xml.substring(0, idx) + replacement + xml.substring(idx);
    return xml;
  }
  function emptyMeta() {
    return { creator: "", lastModifiedBy: "", revision: "", createdUtc: "", modifiedUtc: "",
      lastPrintedUtc: "", title: "", subject: "", keywords: "", description: "", category: "",
      language: "", totalTimeMin: "", application: "", appVersion: "", company: "", manager: "",
      template: "", hasCore: false, hasApp: false };
  }
  function findEntry(entries, name) {
    for (const e of entries) if (e.name === name) return e.data;
    return null;
  }
  function parse(entries) {
    const meta = emptyMeta();
    const coreB = findEntry(entries, "docProps/core.xml");
    const appB = findEntry(entries, "docProps/app.xml");
    const nz = v => v == null ? "" : v;
    if (coreB) {
      meta.hasCore = true;
      const core = dec.decode(coreB);
      meta.creator = nz(getTag(core, "dc:creator"));
      meta.lastModifiedBy = nz(getTag(core, "cp:lastModifiedBy"));
      meta.revision = nz(getTag(core, "cp:revision"));
      meta.createdUtc = nz(getTag(core, "dcterms:created"));
      meta.modifiedUtc = nz(getTag(core, "dcterms:modified"));
      meta.lastPrintedUtc = nz(getTag(core, "cp:lastPrinted"));
      meta.title = nz(getTag(core, "dc:title"));
      meta.subject = nz(getTag(core, "dc:subject"));
      meta.keywords = nz(getTag(core, "cp:keywords"));
      meta.description = nz(getTag(core, "dc:description"));
      meta.category = nz(getTag(core, "cp:category"));
      meta.language = nz(getTag(core, "dc:language"));
    }
    if (appB) {
      meta.hasApp = true;
      const app = dec.decode(appB);
      meta.totalTimeMin = nz(getTag(app, "TotalTime"));
      meta.application = nz(getTag(app, "Application"));
      meta.appVersion = nz(getTag(app, "AppVersion"));
      meta.company = nz(getTag(app, "Company"));
      meta.manager = nz(getTag(app, "Manager"));
      meta.template = nz(getTag(app, "Template"));
    }
    return meta;
  }
  const CORE_CLOSE = "</cp:coreProperties>", APP_CLOSE = "</Properties>";
  const W3C = 'xsi:type="dcterms:W3CDTF"';
  function emptyCoreXml() {
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
      + '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" '
      + 'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" '
      + 'xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
      + "</cp:coreProperties>";
  }
  function emptyAppXml() {
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
      + '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" '
      + 'xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">'
      + "</Properties>";
  }
  async function apply(entries, nm, zipEntryTimeMillis) {
    const coreB = findEntry(entries, "docProps/core.xml");
    const appB = findEntry(entries, "docProps/app.xml");
    let core = coreB == null ? emptyCoreXml() : dec.decode(coreB);
    let app = appB == null ? emptyAppXml() : dec.decode(appB);
    core = setTag(core, "dc:creator", nm.creator, CORE_CLOSE, null);
    core = setTag(core, "cp:lastModifiedBy", nm.lastModifiedBy, CORE_CLOSE, null);
    core = setTag(core, "cp:revision", nm.revision, CORE_CLOSE, null);
    core = setTag(core, "dcterms:created", nm.createdUtc, CORE_CLOSE, W3C);
    core = setTag(core, "dcterms:modified", nm.modifiedUtc, CORE_CLOSE, W3C);
    core = setTag(core, "cp:lastPrinted", nm.lastPrintedUtc ? nm.lastPrintedUtc : null, CORE_CLOSE, null);
    core = setTag(core, "dc:title", nm.title ? nm.title : null, CORE_CLOSE, null);
    core = setTag(core, "dc:subject", nm.subject ? nm.subject : null, CORE_CLOSE, null);
    core = setTag(core, "cp:keywords", nm.keywords ? nm.keywords : null, CORE_CLOSE, null);
    core = setTag(core, "dc:description", nm.description ? nm.description : null, CORE_CLOSE, null);
    core = setTag(core, "cp:category", nm.category ? nm.category : null, CORE_CLOSE, null);
    if (nm.language) core = setTag(core, "dc:language", nm.language, CORE_CLOSE, null);
    app = setTag(app, "TotalTime", nm.totalTimeMin, APP_CLOSE, null);
    app = setTag(app, "Application", nm.application, APP_CLOSE, null);
    app = setTag(app, "AppVersion", nm.appVersion, APP_CLOSE, null);
    app = setTag(app, "Company", nm.company ? nm.company : null, APP_CLOSE, null);
    app = setTag(app, "Manager", nm.manager ? nm.manager : null, APP_CLOSE, null);
    if (nm.template) app = setTag(app, "Template", nm.template, APP_CLOSE, null);
    const out = [];
    let wroteCore = false, wroteApp = false;
    for (const e of entries) {
      let data = e.data;
      if (e.name === "docProps/core.xml") { data = enc.encode(core); wroteCore = true; }
      if (e.name === "docProps/app.xml") { data = enc.encode(app); wroteApp = true; }
      out.push({ name: e.name, data, time: e.time });
    }
    if (!wroteCore) out.push({ name: "docProps/core.xml", data: enc.encode(core), time: zipEntryTimeMillis });
    if (!wroteApp) out.push({ name: "docProps/app.xml", data: enc.encode(app), time: zipEntryTimeMillis });
    return global.ZipUtil.writeZip(out, zipEntryTimeMillis);
  }
  function check(m, createdMs, modifiedMs) {
    const warns = [];
    if (createdMs > 0 && modifiedMs > 0 && createdMs > modifiedMs)
      warns.push("作成日時が更新日時より後になっています");
    const total = parseInt((m.totalTimeMin || "").trim(), 10);
    const totalOk = !Number.isNaN(total);
    if (!totalOk) warns.push("総編集時間 (TotalTime) が数値ではありません");
    if (createdMs > 0 && modifiedMs > 0 && totalOk) {
      const elapsedMin = Math.floor((modifiedMs - createdMs) / 60000);
      if (elapsedMin >= 0 && total > elapsedMin)
        warns.push("総編集時間 " + total + "分 が、作成〜更新の経過 " + elapsedMin + "分 を超えています");
      if (elapsedMin > 24 * 60)
        warns.push("作成〜更新が24時間を超えています (テンプレ流用等ではあり得ますが要確認)");
    }
    const rev = parseInt((m.revision || "").trim(), 10);
    if (Number.isNaN(rev) || rev < 1) warns.push("リビジョン (保存回数) が1未満です");
    if (totalOk && total >= 30 && !Number.isNaN(rev) && rev >= 1 && rev < 3)
      warns.push("総編集時間 " + total + "分 に対してリビジョン " + rev + " は少なめです (目安: 作業時間÷3〜5分)");
    if (!m.creator) warns.push("作成者が空です");
    if (m.creator && m.lastModifiedBy && m.creator !== m.lastModifiedBy)
      warns.push("作成者と最終更新者が違います (共同作業なら正常です)");
    const appLow = (m.application || "").toLowerCase();
    if (appLow.includes("openpyxl") || appLow.includes("libreoffice") || appLow.includes("python") || appLow.includes("apache poi"))
      warns.push("アプリ名にスクリプト/代替ソフトの痕跡があります: " + m.application);
    if (!m.hasCore) warns.push("元ファイルに docProps/core.xml がありませんでした (新規追加します)");
    if (!m.hasApp) warns.push("元ファイルに docProps/app.xml がありませんでした (新規追加します)");
    return warns;
  }
  global.MetaEdit = { parse, apply, check, emptyMeta };
})(typeof window !== "undefined" ? window : globalThis);
