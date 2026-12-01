import type { PDFDocument } from 'pdf-lib'
import { templateOriginal } from './template-documents'
import { uploadedBytes } from './documents'
// TMPL-005: an uploaded PDF is compared with the documents of the templates this person may use. A template is offered
// when the upload is the same file (its SHA-256 fingerprint, confidence 100%) or, when it has the same number of pages at
// the same sizes (within one point, so every field lands where the template put it), when their page text is similar:
// the share of distinct three-word runs the two have in common (Jaccard), offered from 80% and shown rounded down. Both
// documents need at least 20 words to compare by text, so a scan with no text matches only by fingerprint. Nothing is
// placed here: the prepare screen offers the match and applies it only when the sender chooses to.
import { fromBase64 } from './blobs'
import { parsePdf } from './pdf'
import { documentWords } from './pdf-text'
import { sha256, type Actor, type Env } from './model'
import { templateBytes, visibleTemplates, type Template } from './templates'

export const textThreshold = .8
const minimumWords = 20, maxOffers = 5

async function documentShingles(document: PDFDocument) {
  const pages = await documentWords(document)
  const runs = new Set<string>()
  if (pages.reduce((count, words) => count + words.length, 0) < minimumWords) return runs
  for (const [page, words] of pages.entries()) {
    for (let i = 0; i + 2 < words.length; i++) runs.add(page + ':' + words.slice(i, i + 3).join(' '))
  }
  return runs
}
function similarity(a: Set<string>, b: Set<string>) { let shared = 0; for (const run of a) if (b.has(run)) shared++; return shared / (a.size + b.size - shared) }
const sameGeometry = (a: Template['pageSizes'], b: Template['pageSizes']) => a.length === b.length && a.every((size, i) => Math.abs(size.width - b[i].width) <= 1 && Math.abs(size.height - b[i].height) <= 1)

/** `POST /api/inkwell/templates/match`: the templates whose document this upload matches, best first. */
export async function matchTemplates(env: Env, actor: Actor, input: Record<string, unknown>) {
  const bytes = input.uploadId?(await uploadedBytes(env,actor,input.uploadId)).bytes:fromBase64(input.pdfBase64), { document, pageSizes } = await parsePdf(bytes), fingerprint = await sha256(bytes)
  let upload: Set<string> | undefined
  const matches: { template: { id: string; title: string; version: number }; method: 'fingerprint' | 'text'; confidence: number }[] = []
  for (const template of await visibleTemplates(env, actor)) {
    if (template.word) continue
    const candidates=template.documents?.map((d,i)=>({sha256:d.sha256,pageSizes:template.pageSizes.slice(d.pageStart,d.pageStart+d.pages),bytes:()=>templateOriginal(env,template,i),index:i}))??[{sha256:template.originalSha256,pageSizes:template.pageSizes,bytes:()=>templateBytes(env,template),index:undefined}];
    let best:typeof matches[number]|undefined;
    for(const candidate of candidates){
      const named={id:template.id,title:template.title,version:template.version??1,...(candidate.index===undefined?{}:{document:candidate.index})};
      if(candidate.sha256===fingerprint){best={template:named,method:'fingerprint',confidence:100};break;}
      if(!sameGeometry(candidate.pageSizes,pageSizes))continue;
      upload ??= await documentShingles(document)
      if(!upload.size)continue;
      const candidateRuns=await documentShingles((await parsePdf(await candidate.bytes())).document)
      const score=similarity(upload,candidateRuns);if(score>=textThreshold&&(!best||score*100>best.confidence))best={template:named,method:'text',confidence:Math.floor(score*100)};
    }
    if(best)matches.push(best);
  }
  return { matches: matches.sort((a, b) => b.confidence - a.confidence).slice(0, maxOffers) }
}
