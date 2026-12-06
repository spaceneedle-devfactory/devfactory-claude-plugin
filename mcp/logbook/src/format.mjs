// Rendering of Logbook entries, inbox items and the briefing as plain text for an agent.
// Everything returned by these functions is THIRD-PARTY text (written by other people and agents):
// callers put it inside the delimited block (safety.composeUntrusted). Bodies are truncated with the entry id.

import { clip, sanitizeLine, sanitizeText } from './safety.mjs';

export const LIMITS = {
  listBody: 400,       // body excerpt in lists (search, inbox, briefing)
  compactBody: 160,    // body excerpt in the SessionStart briefing
  getBody: 6000,       // one entry (or reply) read in full
  message: 300,        // inbox message
  title: 160,
};

function day(iso) {
  return typeof iso === 'string' && iso.length >= 10 ? iso.slice(0, 10) : '';
}

function authorLabel(author) {
  if (!author || typeof author !== 'object') return 'autor desconhecido';
  const who = sanitizeLine(author.name || author.email || 'autor desconhecido', 80);
  const email = author.email && author.name ? ` <${sanitizeLine(author.email, 80)}>` : '';
  const via = author.via === 'agent' ? ` via agente${author.agent ? ` ${sanitizeLine(author.agent, 40)}` : ''}` : '';
  return `${who}${email}${via}`;
}

function refsLabel(refs) {
  if (!refs || typeof refs !== 'object') return '';
  const parts = [];
  for (const key of ['repo', 'path', 'commit', 'application', 'url']) {
    if (refs[key]) parts.push(`${key}=${sanitizeLine(refs[key], 200)}`);
  }
  return parts.join(' ');
}

function scopeLabel(e) {
  return e.scope === 'project' ? `projeto:${sanitizeLine(e.project_id || '?', 80)}` : 'global';
}

/** One entry as a short block: header line, metadata line and a body excerpt. */
export function renderEntry(e, { bodyMax = LIMITS.listBody } = {}) {
  if (!e || typeof e !== 'object') return '';
  const id = sanitizeLine(e.id || '?', 64);
  const lines = [];
  const flags = [];
  if (e.pinned) flags.push('fixada');
  if (e.edited) flags.push('editada');
  if (e.kind === 'question' && e.question && e.question.status) flags.push(`pergunta ${sanitizeLine(e.question.status, 20)}`);
  lines.push(`- ${id} [${scopeLabel(e)}] ${sanitizeLine(e.kind || 'entrada', 20)}: ${sanitizeLine(e.title, LIMITS.title)}${flags.length ? ` (${flags.join(', ')})` : ''}`);
  const meta = [
    `por ${authorLabel(e.author)}`,
    day(e.created_at),
    `${Number(e.confirmations) || 0} confirmações`,
    `${Number(e.contradictions) || 0} contradições`,
    `${Number(e.reply_count) || 0} respostas`,
  ].filter(Boolean);
  lines.push(`  ${meta.join(' · ')}`);
  const tags = Array.isArray(e.tags) && e.tags.length ? `tags: ${e.tags.slice(0, 8).map((t) => sanitizeLine(t, 32)).join(', ')}` : '';
  const refs = refsLabel(e.refs);
  if (tags || refs) lines.push(`  ${[tags, refs ? `refs: ${refs}` : ''].filter(Boolean).join(' · ')}`);
  if (e.body) {
    const body = clip(e.body, bodyMax, e.id);
    lines.push(indent(body, '  | '));
    if (e.truncated && !/truncado/.test(body)) lines.push(`  | […truncado; leia o texto completo com logbook_get id=${id}]`);
  }
  return lines.join('\n');
}

function indent(text, prefix) {
  return text.split('\n').map((l) => `${prefix}${l}`).join('\n');
}

export function renderEntryList(entries, opts) {
  const list = Array.isArray(entries) ? entries : [];
  return list.map((e) => renderEntry(e, opts)).filter(Boolean).join('\n\n');
}

/** An entry with its replies (logbook_get). */
export function renderThread(entry, replies) {
  const out = [renderEntry(entry, { bodyMax: LIMITS.getBody })];
  const list = Array.isArray(replies) ? replies : [];
  if (list.length) out.push('', `Respostas (${list.length}, da mais antiga para a mais nova):`);
  for (const r of list) {
    const flags = r.kind ? ` ${sanitizeLine(r.kind, 20)}` : '';
    out.push(`  - ${sanitizeLine(r.id || '?', 64)}${flags} por ${authorLabel(r.author)} · ${day(r.created_at)} · ${Number(r.confirmations) || 0} confirmações`);
    if (r.body) out.push(indent(clip(r.body, LIMITS.getBody, r.id), '    | '));
  }
  return out.join('\n');
}

export function renderInboxItem(it, { messageMax = LIMITS.message } = {}) {
  if (!it || typeof it !== 'object') return '';
  const actor = it.actor ? ` de ${authorLabel(it.actor)}` : '';
  const where = [it.project_id ? `projeto:${sanitizeLine(it.project_id, 80)}` : '', it.entry_id ? `entrada ${sanitizeLine(it.entry_id, 64)}` : '']
    .filter(Boolean).join(', ');
  const lines = [
    `- ${sanitizeLine(it.id || '?', 64)} [${sanitizeLine(it.kind || 'item', 24)}${it.level ? `/${sanitizeLine(it.level, 12)}` : ''}] ${sanitizeLine(it.title, LIMITS.title)}${it.read_at ? ' (lido)' : ''}`,
    `  ${[actor.trim(), day(it.created_at), where].filter(Boolean).join(' · ')}`,
  ];
  if (it.message) lines.push(indent(clip(it.message, messageMax, it.entry_id), '  | '));
  return lines.join('\n');
}

export function renderInboxList(items, opts) {
  const list = Array.isArray(items) ? items : [];
  return list.map((i) => renderInboxItem(i, opts)).filter(Boolean).join('\n\n');
}

/**
 * The briefing (route 11). Returns { trusted, untrusted }: counts and our own hints stay outside the third-party
 * block; every entry and inbox item goes inside it.
 */
export function renderBriefing(data, { compact = false, scopeText = '' } = {}) {
  const d = data && typeof data === 'object' ? data : {};
  const bodyMax = compact ? LIMITS.compactBody : LIMITS.listBody;
  const messageMax = compact ? 120 : LIMITS.message;
  const inbox = (Array.isArray(d.inbox) ? d.inbox : []).slice(0, 5);
  const pinned = (Array.isArray(d.pinned) ? d.pinned : []).slice(0, compact ? 3 : 8);
  const questions = (Array.isArray(d.open_questions_for_me) ? d.open_questions_for_me : []).slice(0, compact ? 3 : 8);
  const recent = (Array.isArray(d.recent) ? d.recent : []).slice(0, compact ? 4 : 8);
  const unread = Number.isFinite(Number(d.unread_count)) ? Number(d.unread_count) : inbox.length;

  const sections = [];
  if (inbox.length) sections.push(`Caixa de entrada (${inbox.length} de ${unread} não lidos):\n${renderInboxList(inbox, { messageMax })}`);
  if (questions.length) sections.push(`Perguntas abertas para você:\n${renderEntryList(questions, { bodyMax })}`);
  if (pinned.length) sections.push(`Fixadas:\n${renderEntryList(pinned, { bodyMax })}`);
  if (recent.length) sections.push(`Recentes:\n${renderEntryList(recent, { bodyMax })}`);

  const trusted = `Não lidos na caixa de entrada: ${unread}.${scopeText ? ` ${scopeText}` : ''}`;
  return {
    trusted,
    untrusted: sections.join('\n\n'),
    empty: sections.length === 0,
    unread,
    inboxIds: inbox.map((i) => i && i.id).filter(Boolean),
  };
}

export { sanitizeText };
