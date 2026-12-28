'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const {createCanvas, loadImage} = require('@napi-rs/canvas');
const CRT = require('./renderer.js');
const GIF = require('./gif.js');

async function githubAvatar(user, request=fetch) {
  if (!/^[a-z\d-]{1,39}$/i.test(user)) throw Error('Masukkan username GitHub tanpa @ di settings.json atau jalankan dari GitHub Actions.');
  const headers = {'User-Agent':'crt-readme','Accept':'application/vnd.github+json'};
  if (process.env.GH_TOKEN) headers.Authorization='Bearer '+process.env.GH_TOKEN;
  const profile = await request('https://api.github.com/users/'+user, {
    headers, signal:AbortSignal.timeout(20000), redirect:'error'
  });
  if (!profile.ok) throw Error('Gagal membaca profil GitHub ('+profile.status+').');
  const url = new URL((await profile.json()).avatar_url);
  if (url.protocol!=='https:' || !/^avatars\d*\.githubusercontent\.com$/i.test(url.hostname))
    throw Error('Host avatar GitHub tidak dikenal.');
  url.searchParams.set('s','460');
  // Do not forward the API token to the image host.
  const response=await request(url, {signal:AbortSignal.timeout(20000)});
  if(!response.ok) throw Error('Gagal mengambil foto profil ('+response.status+').');
  const data=Buffer.from(await response.arrayBuffer());
  if(data.length>10*1024*1024) throw Error('Avatar melebihi 10 MB.');
  return loadImage(data);
}

async function build(args, request=fetch) {
  const read=name=>fs.readFile(path.join(__dirname,name),'utf8');
  const settings=JSON.parse(await read('settings.json'));
  const arg=key=>{
    const i=args.indexOf(key);
    if(i<0) return undefined;
    if(!args[i+1] || args[i+1].startsWith('--')) throw Error('Isi nilai '+key);
    return args[i+1];
  };
  const user=arg('--user')||settings.username||process.env.GITHUB_REPOSITORY_OWNER||'';
  const prompt=(settings.prompt??'{username}@nixos:~$').replaceAll('{username}',user);
  const text=await read('profile.txt');
  const presetMode=args.includes('--demo')?'reference':args.includes('--raw')?'avatar':settings.portrait;
  if(!['reference','avatar','auto'].includes(presetMode)) throw Error('Mode portrait tidak dikenal.');
  const preset=presetMode==='avatar'?null:JSON.parse(await read('portrait.json'));
  const file=arg('--avatar');
  const img=presetMode==='reference'?null:file?await loadImage(await fs.readFile(file)):await githubAvatar(user,request);
  const zoom=settings.zoom??1;
  if(!(zoom>=.3 && zoom<=4)) throw Error('Zoom harus antara 0.3 dan 4.');
  const out=path.resolve(arg('--out')||path.join(__dirname,'../assets/crt-profile.gif'));
  if(!/\.(gif|png)$/i.test(out)) throw Error('Gunakan ekstensi .gif atau .png');
  const animate=/\.gif$/i.test(out);
  const scene=CRT.render(createCanvas,img,text,prompt,{preset,zoom,animate});
  const {canvas,grid,presetUsed}=scene;
  const bytes=animate ? await GIF.encode(scene, settings.animation) : canvas.toBuffer('image/png');
  await fs.mkdir(path.dirname(out),{recursive:true});
  await fs.writeFile(out+'.tmp',bytes);
  await fs.rename(out+'.tmp',out);
  console.log('1536 × 1024 | '+grid.lines.length+' baris teks | '+grid.rows+' baris layar | '+(presetUsed?'pola acuan':'avatar')+' | '+out);
  if(grid.step<22) console.warn('Teks akan kecil di layar ponsel. Pertimbangkan meringkas profil.');
  return {grid,presetUsed};
}
if(require.main===module) build(process.argv.slice(2)).catch(err=>{console.error(err.message); process.exitCode=1;});
module.exports={build,githubAvatar};
