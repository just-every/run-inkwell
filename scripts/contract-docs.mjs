// Incrementally migrate legacy acceptance entries while preserving other clauses' recorded journeys.
import { readFileSync, writeFileSync } from 'node:fs'
import { parseContract } from '../src/base/seed-contract.mjs'

const [mode, ...selected] = process.argv.slice(2)
if (!['write','check'].includes(mode) || !selected.length) throw new Error('Choose write or check followed by the clause IDs being reconciled.')
const original=readFileSync('CONTRACT.md','utf8')
const rows=original.split('\n').filter(line=>/^\| `[^`]+` \|/.test(line)).map(line=>line.trim().slice(1,-1).split(/(?<!\\)\|/).map(cell=>cell.trim()))
const tally=group=>[...['done','partial','missing'].map(status=>group.filter(row=>row[3]===status).length),group.length]
const source=original.replace(/(this committed candidate has )\d+ done, \d+ partial and \d+ missing clauses/,(_,prefix)=>{const [done,partial,missing]=tally(rows);return `${prefix}${done} done, ${partial} partial and ${missing} missing clauses`}).replace(/^\| (Published|Target and push further|All) \|.*$/gm,(_,label)=>{
 const group=label==='All'?rows:rows.filter(row=>label==='Published'?row[2]==='published':row[2]!=='published')
 return `| ${label} | ${tally(group).join(' | ')} |`
})
if(mode==='write')writeFileSync('CONTRACT.md',source)
else if(source!==original)throw new Error('Regenerate the contract summary counts.')
const contract=parseContract(source),lines=source.split('\n')
let acceptance=readFileSync('ACCEPTANCE.md','utf8')
 .replace(/\d+ done, \d+ partial and \d+ missing/g,`${contract.counts.done} done, ${contract.counts.partial} partial and ${contract.counts.missing} missing`)
 .replace(/(\d+ missing, )\d+ total\./,(_,prefix)=>`${prefix}${contract.counts.total} total.`)
for(const id of selected){
 const clause=contract.clauses.find(clause=>clause.id===id)
 if(!clause)throw new Error(`Unknown clause ${id}`)
 const cells=lines[clause.row-1].trim().slice(1,-1).split(/(?<!\\)\|/).map(cell=>cell.trim())
 const point=clause.text.split('**Acceptance evidence:**')[1]?.trim()
  ?? (id.startsWith('BASE-AGENT-') ? clause.text.split('**Acceptance.**')[1]?.trim().replace(/\s*\n\s*/g,' ') : undefined)
 if(!point)throw new Error(`The acceptance journey for ${id} must be in CONTRACT.md before regeneration.`)
 const prefix=`- **${id} — `,current=acceptance.split('\n').find(line=>line.startsWith(prefix))
 if(!current&&!id.startsWith('BASE-AGENT-'))throw new Error(`No legacy acceptance entry for ${id}`)
 const replacement=`- **${id} — ${clause.title}** (${clause.status}). ${point[0].toUpperCase()+point.slice(1)} Evidence: ${cells[4]}.`+(cells[5]?` Gap: ${cells[5]}`:'')
 if(current)acceptance=acceptance.replace(current,replacement)
 else acceptance=acceptance.replace(/^Status provenance,/m,replacement+'\n\nStatus provenance,')
 if(!acceptance.includes(replacement))acceptance=acceptance.trimEnd()+'\n\n'+replacement+'\n'
}
acceptance=acceptance.replace(/^Status provenance,.*$/m,`Status provenance: source and test revision \`${contract.commit}\`; resolve the full candidate SHA with git rev-parse HEAD. Contract counts: ${contract.counts.done} done, ${contract.counts.partial} partial and ${contract.counts.missing} missing. CONTRACT.md records proof scope and release boundaries.`)
const claims=['# Clause claims','','Generated from CONTRACT.md. Acceptance journeys remain in ACCEPTANCE.md.','',`Inventory: ${contract.counts.done} done, ${contract.counts.partial} partial, ${contract.counts.missing} missing; ${contract.counts.total} total.`,'','| Clause | Status | Evidence | Details |','| --- | --- | --- | --- |',...contract.clauses.map(clause=>{const cells=lines[clause.row-1].trim().slice(1,-1).split(/(?<!\\)\|/).map(cell=>cell.trim());return `| ${cells[0]} | ${cells[3]} | ${clause.evidence.map(path=>'`'+path+'`').join(', ')} | [Contract status](../CONTRACT.md#status) |`})].join('\n')+'\n'
for(const [path,output] of [['ACCEPTANCE.md',acceptance],['docs/CLAIMS.md',claims]]){
 if(mode==='write')writeFileSync(path,output)
 else if(readFileSync(path,'utf8')!==output)throw new Error(`Regenerate ${path} from CONTRACT.md.`)
}
console.log(`Contract docs ${mode}: ${selected.join(', ')}; ${contract.counts.total} claims`)
