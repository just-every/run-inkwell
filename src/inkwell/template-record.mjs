/** A template reference is provenance. An edited or copied draft may contain a different definition. */
export function usesOnlyTemplates(envelope) {
  if (!envelope.template || envelope.copiedFrom) return false;
  const events = envelope.events ?? [];
  if (events.some(({ action }) => ['envelope.updated', 'envelope.supplement_added', 'envelope.supplement_removed'].includes(action))) return false;
  const prepared = events.find(({ action }) => action === 'envelope.prepared');
  // Microsoft intake can bind a filing template while still using caller-supplied fields and recipients.
  if (prepared?.detail?.microsoftSource) return false;
  if (!envelope.templates?.length) return true;
  const count = prepared?.detail?.composition?.additionalDocuments;
  // Older compositions appended extra PDFs as view-only documents and recorded no source count.
  return count === 0 || (count === undefined && envelope.documents?.at(-1)?.mode !== 'view');
}

/** Composed source versions and frozen approval rules are authenticated business custody. */

/** Template provenance, generated originals and frozen approval rules are authenticated business custody. */
export function validTemplateRecord(e, canonical) {
 if(e.templates===undefined){
  const source=e.template?.wordSourceSha256, prepared=e.events?.find(v=>v.action==='envelope.prepared');
  const audited=prepared?.detail?.template?.wordSourceSha256;
  return e.approvalRules===undefined && source===audited &&
   (source===undefined || (typeof source==='string' && /^[a-f0-9]{64}$/.test(source) && prepared.detail.originalSha256===e.originalSha256));
 }
 try {
  if(!Array.isArray(e.templates)||e.templates.length<2||e.templates.length>20||new Set(e.templates.map(t=>t.id)).size!==e.templates.length)return false;
  if(!e.templates.every(t=>typeof t.id==='string'&&typeof t.title==='string'&&Number.isSafeInteger(t.version)&&t.version>0))return false;
  if(canonical(e.template)!==canonical(e.templates[0]))return false;
  const prepared=e.events.find(v=>v.action==='envelope.prepared');
  return Boolean(prepared&&canonical(prepared.detail.templates)===canonical(e.templates)&&canonical(prepared.detail.approvalRules??[])===canonical(e.approvalRules??[]));
 }catch{return false;}
}
