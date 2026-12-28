const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {createCanvas,loadImage}=require('@napi-rs/canvas');
const {build,githubAvatar}=require('./build.cjs');
const CRT=require('./renderer.js');
test('line endings, wrapping, indentation, empty lines and long words',()=>{
  const g=CRT.layout('OS: NixOS\r\n\r\nLanguages: Python, PHP, TypeScript, JavaScript, Rust\n'+'X'.repeat(130));
  assert.deepEqual(g.lines.slice(0,5),['OS: NixOS','','Languages: Python, PHP,','           TypeScript,','           JavaScript, Rust']);
  assert.equal(g.lines.slice(5).join(''),'X'.repeat(130));
});
test('the shared row pitch fits both 1 and 100 lines',()=>{
  for(const n of [1,8,23,24,25,40,100,160]){
    const lines=Array.from({length:n},(_,i)=>'Baris '+(i+1));
    const g=CRT.layout(lines.join('\n'));
    assert.deepEqual(g.lines,lines);
    assert.equal(g.artRows,g.rows-1);
    assert.ok(g.paletteRow+2<=g.artRows);
    assert.equal(g.firstTextRow,1);
    assert.ok(g.rows>=n+5);
    assert.ok(g.paletteRow>=g.firstTextRow+n+1);
    if(n===8) assert.equal(g.paletteRow,11);
    assert.ok(Math.abs(g.step*g.rows-984)<.001);
  }
  assert.throws(()=>CRT.layout('x\n'.repeat(161)),/terlalu panjang/);
});
test('wide characters and variable-length lines fit the text area',()=>{
  const g=CRT.layout('Hello 你好 — NixOS\n'+'a 🍀 abc 素 '.repeat(175));
  for (const l of g.lines) assert.ok(CRT.units(l)<=g.columns);
});
test('fetch public profile, then avatar without token, then render a real PNG',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'crt-test-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const output=path.join(dir,'avatar.png');
  const c=createCanvas(460,460), ctx=c.getContext('2d');
  ctx.fillStyle='black';ctx.fillRect(0,0,460,460);
  ctx.fillStyle='white';ctx.fillRect(100,100,150,250);
  const seen=[];
  const mock=async(url,opts)=>{
    seen.push(String(url));
    if(seen.length===1) return Response.json({avatar_url:'https://avatars.githubusercontent.com/u/12?v=4'});
    assert.ok(!opts.headers?.Authorization);
    return new Response(c.toBuffer('image/png'));
  };
  const run=await build(['--user','example','--out',output],mock);
  assert.deepEqual(seen,['https://api.github.com/users/example','https://avatars.githubusercontent.com/u/12?v=4&s=460']);
  assert.equal(run.presetUsed,false);
  const img=await loadImage(output);
  assert.deepEqual([img.width,img.height],[1536,1024]);
  const text=await fs.readFile(path.join(__dirname,'profile.txt'),'utf8');
  assert.deepEqual(run.grid.lines,CRT.layout(text).lines);
  await assert.rejects(githubAvatar('example',async()=>new Response('',{status:404})),/404/);
});

test('GIF has valid blocks, configured timing and infinite repetition',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'crt-animation-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const out=path.join(dir,'screen.gif');
  await build(['--demo','--out',out]);
  const bytes=await fs.readFile(out);
  assert.equal(bytes.subarray(0,6).toString(),'GIF89a');
  assert.deepEqual([bytes.readUInt16LE(6),bytes.readUInt16LE(8)],[1536,1024]);
  assert.equal(bytes.subarray(784,795).toString(),'NETSCAPE2.0');
  assert.equal(bytes.readUInt16LE(797),0);
  let p=800,ms=0,count=0;
  while(bytes[p]===33){
    assert.equal(bytes[p+1],249);
    ms+=bytes.readUInt16LE(p+4)*10;
    assert.equal(bytes[p+3],count===0?4:13);
    p+=8;
    assert.equal(bytes[p],44);p+=11;
    while(bytes[p])p+=bytes[p]+1;
    p++;count++;
  }
  assert.equal(bytes[p],59);
  const {seconds=6,blinks=6,sweep=0.6}=require('./settings.json').animation||{};
  assert.equal(ms,Math.round(100*seconds)*10);
  const {rows}=CRT.layout(await fs.readFile(path.join(__dirname,'profile.txt'),'utf8'));
  assert.equal(count,sweep===0?2*blinks:2*blinks*Math.ceil((rows+1)/blinks));
});

test('dynamic profile text keeps the exact layout with live values',()=>{
  const {formatProfile,topLanguages,computeStreak}=require('./update-profile.cjs');
  const settings={prompt:'{username}@nixos:~$',os:'NixOS',
    roleFallback:'Full-stack developer',
    stackExtras:['Laravel','Next.js','Docker','Nix'],
    poweredBy:['Powered by: Coffee &','            curiosity']};
  const text=formatProfile({username:'ramadhafidz',name:'Hafidz Ramadhan',bio:'',
    languages:['TypeScript','C#','CSS','Nix'],repos:12,stars:2,followers:19,
    joined:'2020',streak:25},settings);
  assert.deepEqual(text.trimEnd().split('\n'),[
    'ramadhafidz@nixos',
    '---------------------------',
    'Name: Hafidz Ramadhan',
    'Role: Full-stack developer',
    'OS: NixOS',
    'Stack: TypeScript, C#, CSS,',
    '       Nix, Laravel,',
    '       Next.js, Docker',
    '',
    'Repos: 12      Stars: 2',
    'Followers: 19  Joined: 2020',
    'Streak: 25 days',
    '',
    'Powered by: Coffee &',
    '            curiosity',
  ]);
  assert.deepEqual(topLanguages([
    {language:'TypeScript',fork:false},{language:'TypeScript',fork:false},
    {language:'Python',fork:true},{language:'Nix',fork:false},
  ]),['TypeScript','Nix']);
  const days=[{date:'2026-12-25',level:1},{date:'2026-12-26',level:2},
    {date:'2026-12-27',level:1},{date:'2026-12-28',level:0}];
  assert.equal(computeStreak(days),3);
  assert.equal(computeStreak([{date:'2026-12-27',level:0},
    {date:'2026-12-28',level:0}]),0);
});

test('followers count comes from the web profile counter',()=>{
  const {parseFollowers}=require('./update-profile.cjs');
  const html='<a href="https://github.com/ramadhafidz?tab=followers">'
    +'<svg></svg>\n<span class="text-bold color-fg-default">21</span>\n followers</a>';
  assert.equal(parseFollowers(html),21);
  assert.equal(parseFollowers('<html>no counter</html>'),null);
});
