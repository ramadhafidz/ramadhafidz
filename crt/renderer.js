// Shared CPU renderer. Only the canvas factory differs between Node and a browser.
const CRT = (() => {
  'use strict';
  const W = 1536, H = 1024, left = 24, top = 20, bottom = 1004;
  const split = 880, textX = 938, end = 1472;
  const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
  const segmenter = new Intl.Segmenter('id', {granularity: 'grapheme'});
  const chars = s => Array.from(segmenter.segment(s), t => t.segment);
  function width(s) {
    return /[\p{Extended_Pictographic}\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFF01-\uFF60]/u.test(s) ? 2 : 1;
  }
  const units = s => chars(s).reduce((n,c) => n + width(c), 0);

  function wrap(input, max) {
    const result = [];
    for (const line of input) {
      if (!line.length) { result.push(''); continue; }
      const a = chars(line);
      const prefix = line.match(/^\s*[^:\s][^:]{0,13}: +/u)?.[0] || line.match(/^ */)[0];
      const indent = units(prefix) <= max / 2 ? units(prefix) : 0;
      for (let i = 0; i < a.length;) {
        const pad = i ? indent : 0;
        let used = pad, j = i, space = -1;
        while (j < a.length && used + width(a[j]) <= max) {
          if (a[j] === ' ') space = j;
          used += width(a[j++]);
        }
        if (j < a.length && a[j] !== ' ' && space > i && space - i > (max - pad) * .32) j = space;
        result.push(' '.repeat(pad) + a.slice(i,j).join('').trimEnd());
        i = j;
        while (a[i] === ' ') i++;
      }
    }
    return result;
  }

  function layout(text) {
    const source = text.replace(/\r\n?/g,'\n').replace(/\t/g,'    ').replace(/\n$/,'').split('\n');
    const firstTextRow = 1; // Reserve one shared grid row above the right panel.
    const reserved = firstTextRow + 4; // gap, two palette rows and shell
    for (let rows = Math.max(28, source.length + reserved); rows <= 160 + reserved; rows++) {
      const step = (bottom-top)/rows;
      const columns = Math.floor((end-textX)/(step*.56));
      const lines = wrap(source, columns);
      if (lines.length + reserved > rows) continue;
      // Shared physical cell height for both panels. Reserve final row for shell.
      return {rows, step, columns, lines, firstTextRow, cell:(end-textX)/columns,
        artCols: Math.round((split-left)/(step*.56)), artRows: rows-1,
        paletteRow: Math.min(rows-3, firstTextRow + lines.length + 2)};
    }
    throw new Error('Teks terlalu panjang untuk 1536 × 1024. Ringkas isi agar semua baris bisa terbaca.');
  }

  // Average samples within each physical cell, then normalize to the avatar.
  function sampleAvatar(make, img, grid, zoom=1) {
    const {artCols:cols, artRows:rows} = grid;
    const w = cols*6, h = rows*8, ctx = make(w,h).getContext('2d');
    ctx.fillStyle = '#8c8c8c';
    ctx.fillRect(0,0,w,h);
    const side = Math.min(img.width,img.height) / zoom;
    ctx.drawImage(img, (img.width-side)/2,(img.height-side)/2,side,side,0,0,w,h);
    const data = ctx.getImageData(0,0,w,h).data;
    const values = new Float32Array(cols*rows);
    for (let y=0; y<h; y++) for (let x=0; x<w; x++) {
      const p=(y*w+x)*4;
      values[Math.floor(y/8)*cols + Math.floor(x/6)] +=
        (.26*data[p]+.64*data[p+1]+.1*data[p+2])/48;
    }
    const sorted = values.slice().sort();
    const min = sorted[Math.floor(sorted.length*.035)], max=sorted[Math.floor(sorted.length*.97)];
    const low = Math.min(150,min), range = Math.max(max-low,62);
    return Array.from({length:rows},(_,y)=>Array.from({length:cols},(_,x)=>{
      const v = values[y*cols+x];
      const t = max-min < 5 ? v/255 : clamp((v-low)/range);
      return Math.round(t*8);
    }));
  }

  const colors = [
    [[18,46,16],[227,141,30],[21,224,75],[33,199,128],[241,241,66],[219,119,101],[40,237,140],[166,249,119]],
    [[50,168,48],[241,195,50],[135,246,75],[107,254,165],[248,248,132],[245,207,144],[184,255,158],[228,255,165]]
  ];
  const dark = [[0,20,4],[1,26,4],[2,38,5],[4,46,6],[6,72,8],[10,103,14],[55,150,27],[137,205,72],[219,248,163]];
  const light = [[12,66,13],[34,132,20],[86,208,31],[111,245,37],[106,255,48],[166,255,79],[205,255,127],[229,255,170],[245,255,209]];
  function glow(src, make, div) {
    const w=W/div, h=H/div;
    const c=make(w,h), ctx=c.getContext('2d');
    ctx.drawImage(src,0,0,w,h);
    const pixels=ctx.getImageData(0,0,w,h);
    // Two separable tent passes for soft phosphor bloom.
    let a=pixels.data, b=new Uint8ClampedArray(a.length);
    for (const stride of [4,w*4,4,w*4]) {
      for (let p=0;p<a.length;p++) {
        const l=p-stride, r=p+stride;
        b[p]=(a[l>=0?l:p]+2*a[p]+a[r<a.length?r:p]+2)>>2;
      }
      [a,b]=[b,a];
    }
    ctx.putImageData(pixels,0,0);
    const full=make(W,H).getContext('2d');
    full.drawImage(c,0,0,W,H);
    return full.getImageData(0,0,W,H).data;
  }

  // Keep the art-directed extra hair and shoulders only for the matching avatar.
  function matches(make,img,preset) {
    const fp=sampleAvatar(make,img,{artCols:14,artRows:14}).flat();
    return fp.reduce((sum,n,i)=>sum+Math.abs(n-Number(preset.key[i])),0)/fp.length < .44;
  }

  function render(make, img, text, prompt, opts={}) {
    const grid=layout(text);
    const {step,cell,artCols,artRows,lines,paletteRow}=grid;
    const match=opts.preset && (!img || matches(make,img,opts.preset));
    const matrix=match ? opts.preset.tiles.map(row=>Array.from(row,Number)) : sampleAvatar(make,img,grid,opts.zoom);
    const rows=matrix.length, cols=matrix[0].length;
    const surface=make(W,H), ctx=surface.getContext('2d');
    const raw=ctx.createImageData(W,H), b=raw.data;
    const artHeight=artRows*step;
    const pitch=clamp(step/6.7,2.6,5.4);
    const dotsX=Float32Array.from({length:W},(_,x)=>Math.cos(x*2*Math.PI/pitch));
    const dotsY=Float32Array.from({length:H},(_,y)=>Math.cos(y*2*Math.PI/pitch));
    for (let y=0,p=0;y<H;y++) {
      const row=Math.floor((y-top)/step);
      const ay=clamp(Math.floor(row*rows/artRows),0,rows-1);
      for (let x=0;x<W;x++,p+=4) {
        b[p+3]=255;
        b[p]=1; b[p+1]=24; b[p+2]=6;
        if (x>=left && x<split && y>=top && y<top+artHeight) {
          const ax=Math.floor((x-left)*cols/(split-left));
          const level=matrix[ay][ax];
          const d=clamp(.59+(dotsX[x]+dotsY[y])*.53+(level-4)*.042);
          for(let k=0;k<3;k++) b[p+k]=dark[level][k]*(1-d)+light[level][k]*d;
        }
        const bar=row-paletteRow;
        const swatch=Math.floor((x-textX)/(cell*3));
        if ((bar===0||bar===1) && swatch>=1-bar && swatch<8) {
          for(let k=0;k<3;k++) b[p+k]=colors[bar][swatch][k]*(.95+.04*dotsX[x]*dotsY[y]);
        }
      }
    }
    ctx.putImageData(raw,0,0);
    const font='"DejaVu Sans Mono","Liberation Mono",monospace';
    let beam;
    function write(line,row,x,cw,size,cursor=false) {
      ctx.font=size+'px '+font;
      ctx.textBaseline='alphabetic';
      const m=ctx.measureText('Hg');
      const y=top+(row+.5)*step+(m.actualBoundingBoxAscent-m.actualBoundingBoxDescent)/2;
      ctx.fillStyle='#d1ff96';
      for (const ch of chars(line)) {
        const advance=width(ch)*cw;
        if(ch!==' ') {
          const scale=Math.min(advance/ctx.measureText('M').width, advance/Math.max(1,ctx.measureText(ch).width));
          ctx.save();
          ctx.translate(x,y);
          ctx.scale(scale,1);
          ctx.fillText(ch,0,0);
          ctx.restore();
        }
        x+=advance;
      }
      if(cursor) {
        beam = {x:x+cw*.72, y:top+(row+.5)*step, w:Math.max(2,cw*.24), h:step*.75};
        if (!opts.animate) ctx.fillRect(beam.x-beam.w/2,beam.y-beam.h/2,beam.w,beam.h);
      }
    }
    ctx.shadowColor="rgba(112,255,33,0.82)"; ctx.shadowBlur=step*.23;
    lines.forEach((s,i)=>write(s,grid.firstTextRow+i,textX,cell,step*.76));
    const cw=Math.min(cell*.88,(split-left-72)/(units(prompt)+2));
    write(prompt,artRows,left+28,cw,Math.min(step*.68,cw*1.5),true);
    const base=ctx.getImageData(0,0,W,H).data;
    const near=glow(surface,make,4), far=glow(surface,make,16);
    const out=make(W,H), dest=out.getContext('2d'), pixels=dest.createImageData(W,H);
    const rgb=pixels.data;
    const glass = opts.animate ? new Int16Array(W*H).fill(-1) : null;
    const cursor = [];
    const sweepMask=glass && new Uint8Array(W*H);
    const artCellWidth=(split-left)/artCols;
    // Inverse barrel warp ONCE, after compositing text and tiles, to keep rows aligned.
    let seed=57481;
    for (let y=0,p=0;y<H;y++) for(let x=0;x<W;x++,p+=4) {
      const u=(x-W/2)/(W/2), v=(y-H/2)/(H/2);
      const a=u*(1+.048*v*v+.009*u*u), d=v*(1+.082*u*u+.007*v*v);
      const sx=(1+a)*W/2, sy=(1+d)*H/2;
      const ix=Math.floor(sx), iy=Math.floor(sy);
      const dx=Math.abs(a)*768-702, dy=Math.abs(d)*512-455;
      const rim=50-Math.hypot(Math.max(dx,0),Math.max(dy,0))-Math.min(Math.max(dx,dy),0);
      rgb[p+3]=255;
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      const noise=(seed/4294967296-.5);
      if(rim<=0||ix<0||ix>=W-1||iy<0||iy>=H-1) {
        const z=6+4*noise+Math.max(0,1-Math.abs(rim+2)*.65)*28;
        rgb[p]=z*.29; rgb[p+1]=z; rgb[p+2]=z*.35;
        continue;
      }
      if (glass && rim>3) {
        // Use the same unwarped coordinates as the terminal grid.
        // Keep the glass margin, scanline seams and cell gutters dark.
        const yCell=(sy-top)/step, row=Math.floor(yCell);
        const inArt=sx<split && row<artRows;
        const colWidth=inArt?artCellWidth:cell;
        const xCell=(sx-(inArt?left:textX))/colWidth;
        const uCell=(xCell-Math.floor(xCell))*colWidth;
        const vCell=(yCell-row)*step;
        const i=p>>2;
        if(row>=0 && row<grid.rows && sx>=left && sx<W-left &&
           Math.min(vCell,step-vCell)>Math.max(1,step*.047) &&
           Math.min(uCell,colWidth-uCell)>Math.min(.68,colWidth*.06)) {
          // A 2-bit halftone level inside the active cell, never a blurred band.
          const grain=dotsX[ix]+dotsY[iy];
          const level=grain>.28 ? 3 : grain>-.9 ? 2 : 1;
          sweepMask[i]=level;
          glass[i]=row;
        }
        const dx = Math.max(0,Math.abs(sx-beam.x)-beam.w*.5);
        const dy = Math.max(0,Math.abs(sy-beam.y)-beam.h*.5);
        if(dx < 16 && dy < 16) {
          const r=dx*dx+dy*dy;
          const a=Math.max(0,1-Math.sqrt(r))+.42*Math.exp(-r/36)+.13*Math.exp(-r/112);
          if(a>.009) cursor.push([p>>2,Math.min(1,a)]);
        }
      }
      const fx=sx-ix,fy=sy-iy,j=4*(iy*W+ix),l=j+4*W;
      const dist=Math.abs((sy-top)/step-Math.round((sy-top)/step))*step;
      const seam=.20+.80*clamp((dist-step*.026)*1.25);
      const edge=clamp(rim/24);
      const shade=(.42+.58*edge)*(1-.115*(u*u+v*v))*(.976+.024*Math.cos(sy*Math.PI));
      const glint= Math.exp(-((u+.78)**2/.022+(v+.862+.39*(u+.78)-.65*(u+.78)**2)**2/.00110));
      const side= Math.exp(-((rim-10)**2)/16-((v+.39)**2)/.13)*(u>.7?1:0);
      const shine=glint*245+side*166+14*Math.exp(-rim*.1);
      for(let k=0;k<3;k++){
        const signal=((1-fx)*base[j+k]+fx*base[j+4+k])*(1-fy)+
          ((1-fx)*base[l+k]+fx*base[l+4+k])*fy;
        const value=(signal*seam*.90 + .22*near[j+k]+.112*far[j+k])*shade;
        rgb[p+k]=value+shine*(k===1?1:.89)+noise*(6+value*.038);
      }
    }
    dest.putImageData(pixels,0,0);
    return {canvas:out,grid,presetUsed:!!match,glass,sweepMask,cursor};
  }
  return {render,layout,sampleAvatar,units,matches};
})();
if (typeof module !== 'undefined') module.exports=CRT;
