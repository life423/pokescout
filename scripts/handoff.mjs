// Run from the checkout with all writers stopped. Snapshots contain private data.
import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { execFileSync } from 'node:child_process';

const data = path.resolve(process.env.POKEMON_FLIPPER_DATA_DIR || 'data');
const quota = path.join(os.tmpdir(), 'pokemon-flipper-ebay-quota');
const marker = '.pokescout-handoff.json';
const key = process.env.EBAY_CLIENT_ID?.trim();
const account = createHash('sha256').update(key || '').digest('hex');
const commit = () => execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const exists = p => fs.lstat(p).then(() => true, e => { if (e.code !== 'ENOENT') throw e; return false; });
async function digest(p) {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(p)) hash.update(chunk);
    return hash.digest('hex');
}
async function inventory(root, prefix = '') {
    const files = [];
    for (const item of await fs.readdir(root, { withFileTypes: true })) {
        const name = prefix + item.name;
        if (name === marker) continue;
        if (/\.(lock|tmp)$/i.test(name)) throw Error('A pending write must be resolved before transfer.');
        if (item.isDirectory()) files.push(...await inventory(path.join(root, item.name), name + '/'));
        else if (item.isFile()) files.push([name, await digest(path.join(root, item.name))]);
        else throw Error('Unsupported entry: ' + name);
    }
    return files.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
}
async function state(d, q) {
    const files = await inventory(d);
    const quotas = [];
    for (const ext of ['.json', '.bulk.json', '.pace']) {
        const name = account + ext;
        if (await exists(path.join(q, name + '.lock'))) throw Error('eBay quota is busy.');
        if (await exists(path.join(q, name))) quotas.push([name, await digest(path.join(q, name))]);
    }
    return { files, quotas };
}
async function copyFiles(entries, from, to) {
    for (const [name] of entries) {
        const dest = path.join(to, name);
        await fs.mkdir(path.dirname(dest), { recursive: true, mode: 0o700 });
        await fs.copyFile(path.join(from, name), dest, fs.constants.COPYFILE_EXCL);
    }
}
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
async function save(p, obj) {
    const tmp = p + '.' + randomUUID();
    await fs.writeFile(tmp, JSON.stringify(obj), {mode: 0o600, flag: 'wx'});
    await fs.rename(tmp, p);
}
async function main() {
    const [action, dest] = process.argv.slice(2);
    if (!['export','import'].includes(action) || !dest) throw Error('Use export or import followed by a private snapshot folder path.');
    if (!key || (process.env.POKEMON_FLIPPER_STORAGE || 'file') !== 'file') throw Error('Configure the local eBay client ID and file storage first.');
    const snap = path.resolve(dest), sd = path.join(snap,'data'), sq = path.join(snap,'quota');
    for (const root of [data, quota]) {
        if (snap === root || snap.startsWith(root + path.sep) || root.startsWith(snap + path.sep)) throw Error('Use a separate snapshot directory.');
    }
    if (snap.startsWith(process.cwd() + path.sep) || snap === process.cwd()) throw Error('Keep snapshots outside the checkout.');
    const tracking = path.join(data, marker);
    const previous = await exists(tracking) ? JSON.parse(await fs.readFile(tracking)) : null;
    if (action === 'export') {
        for (const f of ['ai-spending.json','ai-spending-v2.json']) JSON.parse(await fs.readFile(path.join(data,f)));
        const original = await state(data, quota);
        await fs.mkdir(snap, {mode:0o700});
        await fs.mkdir(sd);
        await copyFiles(original.files, data, sd);
        await copyFiles(original.quotas, quota, sq);
        if (!same(original, await state(sd,sq)) || !same(original, await state(data,quota))) throw Error('Source changed or copy failed verification.');
        const manifest = {version:1, id:randomUUID(), ancestors:previous ? [...previous.ancestors, previous.id] : [], commit:commit(), account, state:original};
        await save(path.join(snap,'manifest.json'),manifest);
        await save(tracking,manifest);
        console.log('Verified snapshot:', snap);
        return;
    }
    const manifest = JSON.parse(await fs.readFile(path.join(snap,'manifest.json')));
    if (manifest.version !== 1 || manifest.commit !== commit() || manifest.account !== account) throw Error('Match the source Git commit and eBay account first.');
    const verified = await state(sd,sq);
    if (!same(verified,manifest.state)) throw Error('Snapshot verification failed.');
    for (const f of ['ai-spending.json','ai-spending-v2.json']) JSON.parse(await fs.readFile(path.join(sd,f)));
    await fs.mkdir(data,{recursive:true});
    const local = await state(data,quota);
    if (previous && previous.id !== manifest.id && !manifest.ancestors.includes(previous.id)) throw Error('Snapshot does not descend from the local handoff.');
    if (same(local,verified)) { await save(tracking,manifest); console.log('Already matches snapshot.'); return; }
    if (previous) {
        if (!manifest.ancestors.includes(previous.id) || !same(previous.state,local)) throw Error('Stale snapshot or independent local changes. Local state was preserved.');
    } else if (local.files.length || local.quotas.length) throw Error('Existing untracked state. Back it up and reconcile it before first import.');
    const stage = data + '.incoming-' + randomUUID();
    const backup = data + '.backup-' + randomUUID();
    await fs.mkdir(stage,{mode:0o700});
    await copyFiles(verified.files,sd,stage);
    await save(path.join(stage,marker),manifest);
    const qstage = path.join(stage,'.quota-incoming-' + randomUUID());
    await copyFiles(verified.quotas,sq,qstage);
    if (!same(await inventory(stage).then(rows=>rows.filter(([n])=>!n.startsWith(path.basename(qstage)+'/'))),verified.files)) throw Error('Staged data verification failed.');
    await fs.mkdir(quota,{recursive:true,mode:0o700});
    await fs.rename(data,backup);
    const qb = path.join(backup,'.handoff-quota-' + manifest.id);
    let changingQuota = false;
    try {
        await copyFiles(local.quotas,quota,qb);
        changingQuota = true;
        for (const [name] of local.quotas) await fs.unlink(path.join(quota,name));
        await copyFiles(verified.quotas,qstage,quota);
        await fs.rm(qstage,{recursive:true,force:true});
        if (!same(await state(stage,quota),verified)) throw Error('Final verification failed.');
        await fs.rename(stage,data);
    } catch (error) {
        if (changingQuota) {
            for (const ext of ['.json','.bulk.json','.pace']) await fs.rm(path.join(quota,account+ext),{force:true});
            await copyFiles(local.quotas,qb,quota);
        }
        await fs.rm(qb,{recursive:true,force:true});
        await fs.rename(backup,data);
        throw error;
    }
    console.log('Imported and verified. Previous data:',backup);
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
