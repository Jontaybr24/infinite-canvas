// "Report a Drawing": anybody may point a moderator to a drawing, signed in or not. A report never hides
// anything by itself, and nobody learns from it who drew the marks or who sent the report.
//
// - Reports that share a mark with an open one join it, so a drawing has one open report with a count.
// - Marks a moderator has judged after a report stay judged: a drawing comes back only with a mark in it
//   that no moderator has judged yet.
// - Who reported is kept as a keyed hash, only until a moderator answers. What stays is how many of somebody's
//   reports were right, without which ones (report-trust.js).

import { describeGroup } from './flagged.js';
import { SIZES } from './drawings.js';
import { attachViews, splitByView } from './space-strokes.js';
import { getRootCanvasById } from './canvases.js';

export const REPORT_REASONS = Object.freeze(['nudity', 'hate', 'gore', 'harassment', 'other']);
const MAX_NOTE = 200;
const MAX_NOTES_SHOWN = 5;
const KEEP_GONE_MS = 60 * 60 * 1000; // a moderator may bring a deleted drawing back, and its report with it

function fail(status, message, extra) {
  return Object.assign(new Error(message), { status }, extra);
}

function cleanNote(note) {
  if (note == null) return '';
  if (typeof note !== 'string' || note.length > MAX_NOTE) throw fail(400, `Please keep the text under ${MAX_NOTE} characters.`);
  // One line of plain text: no control characters and nothing that turns the reading direction around
  return note.replace(/[\p{Cc}\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]+/gu, ' ').trim();
}

export function cleanReport(body) {
  const { strokeId, reason, note, size = 'drawing' } = body && typeof body === 'object' ? body : {};
  if (!Number.isSafeInteger(strokeId) || strokeId <= 0) throw fail(400, 'Invalid stroke id');
  if (!REPORT_REASONS.includes(reason)) throw fail(400, 'Please choose a reason.');
  if (!SIZES.includes(size)) throw fail(400, 'Invalid size');
  return { strokeId, reason, size, note: cleanNote(note) };
}

// Strokes painted in the air lie on many planes; the plane that holds most of them stands for the drawing.
function mainPart(dbCtx, sheet, rows) {
  const parts = splitByView(attachViews(dbCtx, rows, sheet.face));
  if (parts.length === 0) return rows;
  const { view, rows: part } = parts.reduce((a, b) => (b.rows.length > a.rows.length ? b : a));
  return part.map((r) => ({ ...r, view }));
}

export function createDrawingReports(dbCtx, safety, drawings, limits, trust, onNew = () => {}) {
  const { stmts } = dbCtx;

  // Where the drawing of one mark is, for the frame around it: the whole of it, and in `sizes` each smaller one
  // that is not the same. Says nothing else about it.
  function outline(strokeId) {
    const { ids, canvasId } = drawings.find(strokeId);
    const sheet = stmts.getCanvasById.get(canvasId);
    const frameOf = (marks) => {
      const d = describeGroup(sheet, mainPart(dbCtx, sheet, marks.map((id) => stmts.getStrokeWithBbox.get(id))), limits);
      return { x: d.x, y: d.y, z: d.z, bbox: d.bbox, solid: d.solid || 'flat', face: d.faceIndex, ...(d.view ? { view: d.view } : {}) };
    };
    const sizes = SIZES.filter((size, i) => i === 0 || ids[size].length > ids[SIZES[i - 1]].length)
      .map((size) => ({ size, ...frameOf(ids[size]) }));
    const { size, ...whole } = sizes.at(-1);
    return { canvasId, ...whole, sizes };
  }

  // `report` comes from cleanReport, `who` is { person, net }. The answer is the same whatever became of it.
  function submit({ strokeId, reason, note, size = 'drawing' }, who, nowMs) {
    const personKey = who.person;
    const { ids: { [size]: ids }, canvasId, rootId } = drawings.find(strokeId);
    const weight = trust.weigh(who, nowMs);
    if (weight === 'drop') return { ok: true };
    let isNew = false;
    dbCtx.tx(() => {
      const open = new Set();
      let news = false;
      for (const id of ids) {
        const states = stmts.listReportsOfMark.all(id);
        for (const r of states) if (r.state === 'pending') open.add(r.id);
        news ||= !states.some((r) => r.state === 'dismissed' || r.state === 'hidden')
          && stmts.getStrokeById.get(id).flag_override !== 'nsfw';
      }
      if (!news) return; // a moderator has seen every one of these marks
      let [target, ...others] = [...open].sort((a, b) => a - b);
      if (target == null || !stmts.isReporter.get(target, personKey)) {
        if (stmts.countOpenReportsBy.get(personKey).cnt >= limits.REPORT_MAX_OPEN) {
          throw fail(429, 'You have many reports waiting. Please try again later.');
        }
      }
      target ??= Number(stmts.insertReport.run(rootId, canvasId, nowMs).lastInsertRowid);
      for (const other of others) { // this drawing connects two reports: they were about the same thing
        stmts.moveReportMarks.run(target, other);
        stmts.moveReporters.run(target, other);
        stmts.deleteReport.run(other);
      }
      for (const id of ids) stmts.addReportMark.run(id, target);
      stmts.addReporter.run(target, personKey, reason, note, nowMs, who.net);
      isNew = open.size === 0;
    });
    if (isNew) onNew(weight === 'tell' && trust.mayAlarm(who, nowMs));
    return { ok: true };
  }

  function settle(id, state, nowMs, by) {
    const done = stmts.decideReport.run(state, nowMs, by, id).changes > 0;
    if (done) stmts.forgetReporters.run(id);
    return done;
  }

  // For moderators. A report whose drawing is gone, or that a moderator has hidden meanwhile, closes itself.
  function listPending(canvasId, nowMs) {
    const root = getRootCanvasById(dbCtx, Number(canvasId));
    if (!root) throw fail(404, 'Canvas not found');
    const reports = [];
    for (const rp of stmts.listPendingReports.all(root.id)) {
      const rows = stmts.listReportStrokes.all(rp.id);
      if (rows.length === 0) {
        const { at } = stmts.getReportRemovedAt.get(rp.id);
        if (at == null || nowMs - at > KEEP_GONE_MS) settle(rp.id, 'gone', nowMs, null);
        continue;
      }
      if (rows.every((r) => r.flag_override === 'nsfw')) { settle(rp.id, 'hidden', nowMs, null); continue; }
      const sheet = stmts.getCanvasById.get(rp.canvas_id);
      const people = stmts.listReporters.all(rp.id);
      const reasons = REPORT_REASONS
        .map((reason) => ({ reason, count: people.filter((p) => p.reason === reason).length }))
        .filter((r) => r.count > 0)
        .sort((a, b) => b.count - a.count);
      const hidden = rows.filter((r) => r.flag != null && r.flag_override !== 'safe').length;
      const strokeIds = rows.map((r) => r.id);
      reports.push({
        ...describeGroup(sheet, mainPart(dbCtx, sheet, rows), limits),
        strokeIds,
        strokeCount: strokeIds.length,
        reportId: rp.id,
        reportedAt: rp.created_at,
        people: people.length,
        reasons,
        notes: people.map((p) => p.note).filter(Boolean).slice(0, MAX_NOTES_SHOWN),
        hidden: hidden === 0 ? 'none' : hidden === rows.length ? 'all' : 'some',
      });
    }
    return { reports };
  }

  // `marks` is how many marks the moderator was shown and `newest` the last of them: a report that got other
  // marks meanwhile has to be seen again.
  function decide(reportId, { decision, marks, newest }, by, nowMs) {
    if (decision !== 'hide' && decision !== 'dismiss') throw fail(400, 'Expected hide or dismiss');
    const rp = stmts.getReport.get(Number(reportId));
    if (!rp) throw fail(404, 'Report not found');
    if (rp.state !== 'pending') throw fail(409, 'Someone already answered this one.');
    const ids = stmts.listReportStrokes.all(rp.id).map((r) => r.id);
    if (ids.length === 0) throw fail(409, 'This drawing was removed.');
    if ((Number.isInteger(marks) && ids.length > marks) || (Number.isInteger(newest) && ids.at(-1) > newest)) throw fail(409, 'This report has new marks. Please look again.', { reason: 'grown' });
    const res = decision === 'hide' ? safety.markStrokesNsfw(rp.canvas_id, ids) : { bySheet: [] };
    const state = decision === 'hide' ? 'hidden' : 'dismissed';
    trust.learn(stmts.listReporters.all(rp.id), decision === 'hide', nowMs);
    settle(rp.id, state, nowMs, by);
    return { state, bySheet: res.bySheet };
  }

  return { outline, submit, listPending, decide };
}
