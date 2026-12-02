import { insist } from './model'
import { readBytes } from './body'

export function csvRows(source: string, strict = false): string[][] {
 const rows: string[][] = []
 let row: string[] = [], cell = '', quoted = false, closed = false
 for (let i = 0; i < source.length; i++) {
  const c = source[i]
  if (quoted) {
   if (c === '"' && source[i + 1] === '"') { cell += '"'; i++ }
   else if (c === '"') { quoted = false; closed = true }
   else cell += c
  } else if (c === ',' || c === '\n' || c === '\r') {
   row.push(cell)
   cell = ''
   closed = false
   if (c !== ',') {
    if (c === '\r' && source[i + 1] === '\n') i++
    rows.push(row)
    row = []
   }
  } else {
   insist(!strict || (!closed && (c !== '"' || !cell)), `Malformed quoting in CSV record ${rows.length + 1}.`)
   if (c === '"' && !cell) quoted = true
   else cell += c
  }
 }
 insist(!quoted, 'Close the quoted CSV field.')
 if (cell || row.length || (strict && closed)) { row.push(cell); rows.push(row) }
 return rows
}
const xmlText=(s:string)=>s.replace(/<[^>]*>/g,'').replace(/&#x([a-f\d]+);|&#(\d+);|&(amp|lt|gt|quot|apos);/gi,(_,hex,dec,name)=>hex||dec?String.fromCodePoint(parseInt(hex??dec,hex?16:10)):({amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"} as Record<string,string>)[name])
/** Read the first ordinary worksheet, bounded before and during inflation. Macros and formulas are never executed. */
async function xlsxRows(bytes:Uint8Array){
 const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),files=new Map<string,string>();let end=-1,total=0
 for(let p=bytes.length-22;p>=Math.max(0,bytes.length-65557);p--)if(view.getUint32(p,true)===0x06054b50){end=p;break}
 insist(end>=0,'Upload an ordinary XLSX workbook.');let at=view.getUint32(end+16,true);const count=view.getUint16(end+10,true);insist(count<=200,'The workbook has too many entries.')
 for(let n=0;n<count;n++){insist(at+46<=bytes.length&&view.getUint32(at,true)===0x02014b50,'Invalid XLSX directory.');const flags=view.getUint16(at+8,true),method=view.getUint16(at+10,true),size=view.getUint32(at+20,true),uncompressed=view.getUint32(at+24,true),len=view.getUint16(at+28,true),extra=view.getUint16(at+30,true),comment=view.getUint16(at+32,true),offset=view.getUint32(at+42,true),name=new TextDecoder().decode(bytes.slice(at+46,at+46+len));at+=46+len+extra+comment
 if(!['xl/sharedStrings.xml','xl/workbook.xml','xl/_rels/workbook.xml.rels'].includes(name)&&!/^xl\/worksheets\/sheet\d+\.xml$/.test(name))continue
 insist(!(flags&1)&&[0,8].includes(method)&&uncompressed<=4_000_000,'Unsupported or oversized XLSX entry.');insist(offset+30<=bytes.length&&view.getUint32(offset,true)===0x04034b50,'Invalid XLSX entry.');const start=offset+30+view.getUint16(offset+26,true)+view.getUint16(offset+28,true);insist(start+size<=bytes.length,'Incomplete XLSX entry.');let stream=new Blob([bytes.slice(start,start+size)]).stream();if(method===8)stream=stream.pipeThrough(new DecompressionStream('deflate-raw'))
 const reader=stream.getReader(),chunks:Uint8Array[]=[];let length=0;try{while(true){const r=await reader.read();if(r.done)break;length+=r.value.length;total+=r.value.length;insist(length<=4_000_000&&total<=8_000_000,'The expanded workbook is too large.');chunks.push(r.value)}}finally{await reader.cancel()}
 insist(length===uncompressed,'Incomplete XLSX content.');const decoded=new TextDecoder('utf-8',{fatal:true}).decode(await new Blob(chunks as BlobPart[]).arrayBuffer());insist(!/<!DOCTYPE|<!ENTITY/i.test(decoded),'XML declarations are not supported.');files.set(name,decoded)
 }
 const strings=[...(files.get('xl/sharedStrings.xml')??'').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map(m=>xmlText(m[1]))
 const first=files.get('xl/workbook.xml')?.match(/<sheet\b[^>]*\br:id="([^"]+)"/),relation=first?[...(files.get('xl/_rels/workbook.xml.rels')??'').matchAll(/<Relationship\b([^>]+)\/?\s*>/g)].find(m=>new RegExp(`\\bId="${first[1].replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}"`).test(m[1])):undefined
 const target=relation?.[1].match(/\bTarget="([^"]+)"/)?.[1],path=target?(target.startsWith('/')?target.slice(1):'xl/'+target.replace(/^\.\//,'')):'xl/worksheets/sheet1.xml',sheet=files.get(path);insist(sheet,'The first worksheet could not be read.')
 const rows:string[][]=[];for(const match of sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)){const row:string[]=[];for(const c of match[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)){insist(!/<f\b/.test(c[2]),'Replace spreadsheet formulas with values before uploading.');const ref=c[1].match(/\br="([A-Z]+)\d+"/)?.[1];insist(ref,'A worksheet cell needs a reference.');let index=0;for(const letter of ref)index=index*26+letter.charCodeAt(0)-64;insist(index<=300,'Use at most 300 columns.');const value=c[2].match(/<v\b[^>]*>([\s\S]*?)<\/v>/)?.[1]??'';row[index-1]=/\bt="s"/.test(c[1])?(strings[Number(value)]??''):/\bt="inlineStr"/.test(c[1])?xmlText(c[2]):xmlText(value)}rows.push(row);insist(rows.length<=1001,'Upload at most 1,000 rows.')}return rows
}
export async function readBulkSheet(request:Request){const bytes=await readBytes(request,2_000_000);let rows:string[][];try{rows=bytes[0]===0x50&&bytes[1]===0x4b?await xlsxRows(bytes):csvRows(new TextDecoder('utf-8',{fatal:true}).decode(bytes).replace(/^\uFEFF/,''))}catch(error){if(error instanceof Error&&'status'in error)throw error;insist(false,'The spreadsheet could not be read. Upload UTF-8 CSV or XLSX values.')}rows=rows!.filter(r=>r.some(v=>v?.trim()));const header=rows.shift();insist(header&&header.length,'The spreadsheet is empty.');insist(rows.length>0&&rows.length<=1000,'Upload between 1 and 1,000 rows.');const names=header.map(h=>h?.trim()??'');insist(new Set(names).size===names.length,'Column names must be unique.');return rows.map(row=>Object.fromEntries(names.map((name,i)=>[name,row[i]?.trim()??'']))) }
