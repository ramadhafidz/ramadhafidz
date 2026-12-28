// Self-contained GIF89a encoder shared by Node.js and the offline editor.
const GIF=(()=>{
  'use strict';
  const clamp=(v,l,h)=>Math.min(h,Math.max(l,v));

  // One median-cut palette for the whole loop prevents color flicker.
  function quantize(rgba) {
    const hist=new Map();
    const key=(r,g,b)=>((r>>3)<<10)|((g>>3)<<5)|(b>>3);
    for(let i=0;i<rgba.length;i+=4){
      const r=rgba[i],g=rgba[i+1],b=rgba[i+2],k=key(r,g,b);
      let v=hist.get(k);
      if(!v){v=[0,0,0,0,k];hist.set(k,v)}
      v[0]+=r;v[1]+=g;v[2]+=b;v[3]++;
    }
    const list=[...hist.values()];
    for(const v of list){
      for(let i=0;i<3;i++)v[i]/=v[3];
      v[3]=Math.sqrt(v[3]);
    }
    function box(items) {
      const lo=[255,255,255],hi=[0,0,0];
      let mass=0;
      for(const v of items){
        mass+=v[3];
        for(let i=0;i<3;i++){
          lo[i]=Math.min(lo[i],v[i]);hi[i]=Math.max(hi[i],v[i]);
        }
      }
      const ranges=hi.map((v,i)=>(v-lo[i]) * [1,1.2,.85][i]);
      const axis=ranges.indexOf(Math.max(...ranges));
      return {items,axis,mass,score:ranges[axis]*Math.pow(mass,.3)};
    }
    const bins=[box(list)];
    while(bins.length<209){
      bins.sort((a,b)=>b.score-a.score);
      if(!bins[0].score)break;
      const {items,axis,mass}=bins.shift();
      items.sort((a,b)=>a[axis]-b[axis]);
      let acc=0,m=0;
      while(acc<mass*.5 && m<items.length-1)acc+=items[m++][3];
      bins.push(box(items.slice(0,m)),box(items.slice(m)));
    }
    const palette=[[0,0,0]]; // zero = no change
    for(const {items,mass} of bins){
      palette.push([0,1,2].map(c=>Math.round(items.reduce((s,v)=>s+v[c]*v[3],0)/mass)));
    }
    function nearest(r,g,b) {
      let id=1,best=Infinity;
      for(let i=1;i<palette.length;i++){
        const v=palette[i],d=(r-v[0])**2+1.35*(g-v[1])**2+.75*(b-v[2])**2;
        if(d<best){best=d;id=i}
      }
      return id;
    }
    const lookup=new Uint8Array(32768);
    for(const [r,g,b,,k] of list)lookup[k]=nearest(r,g,b);
    const pixels=new Uint8Array(rgba.length/4);
    for(let i=0,j=0;i<rgba.length;i+=4,j++)pixels[j]=lookup[key(rgba[i],rgba[i+1],rgba[i+2])];
    // Dedicated shades for the phosphor reflection on the dark panel and beam.
    for(let i=0;i<30;i++)palette.push([2+i,22+i*2,5+Math.round(i*.95)]);
    for(let i=0;i<16;i++)palette.push([5+15*i,Math.min(255,35+19*i),10+13*i]);
    return {palette,pixels,nearest};
  }

  // Write only changed scanlines. Index 0 keeps the previous composed pixel.
  function writer(w,h,palette) {
    let buffer=new Uint8Array(1024*1024),n=0;
    function byte(v){
      if(n===buffer.length){const more=new Uint8Array(n*2);more.set(buffer);buffer=more}
      buffer[n++]=v;
    }
    function word(v){byte(v);byte(v>>8)}
    function bytes(...values){for(const v of values)byte(v)}
    function ascii(str){for(const c of str)byte(c.charCodeAt(0))}
    ascii('GIF89a');word(w);word(h);bytes(0xf7,0,0);
    for(let i=0;i<256;i++)bytes(...(palette[i]||[0,0,0]));
    bytes(33,255,11);ascii('NETSCAPE2.0');bytes(3,1,0,0,0);
    // Use disposal 3 after the first frame. The decoder restores the static
    // CRT between exposures, so the trailing edge never has to be re-encoded.
    const prev=new Uint8Array(w*h),delta=new Uint8Array(w*h);
    const dict=new Uint16Array(1<<20),keys=new Int32Array(4096);
    let next=258;
    function reset(){while(next>258)dict[keys[--next]]=0}
    function frame(image,delay,first){
      let top=h,bottom=0;
      for(let y=0,i=0;y<h;y++){
        let changed=false;
        for(let x=0;x<w;x++,i++){
          const v=image[i];
          if(v===prev[i])delta[i]=0;
          else {changed=true;delta[i]=v;if(first)prev[i]=v}
        }
        if(changed){if(top>y)top=y;bottom=y}
      }
      if(top===h)top=bottom=0;
      bytes(33,249,4,first?4:13);word(delay);bytes(0,0);
      byte(44);word(0);word(top);word(w);word(bottom-top+1);bytes(0,8);
      let size=9,acc=0,bits=0,head=n;
      byte(0);
      function emit(v) {
        if(n-head===256){buffer[head]=255;head=n;byte(0)}
        byte(v);
      }
      function code(value){
        acc|=value<<bits; bits+=size;
        while(bits>=8){emit(acc);bits-=8;acc>>>=8}
        if(next===(1<<size)&&size<12)size++;
      }
      reset();code(256);
      let prefix=delta[top*w];
      for(let j=top*w+1,end=(bottom+1)*w;j<end;j++){
        const pixel=delta[j], k=(prefix<<8)|pixel;
        if(dict[k]){prefix=dict[k];continue}
        code(prefix);
        if(next<4096){keys[next]=k;dict[k]=next++}
        else{code(256);reset();size=9}
        prefix=pixel;
      }
      code(prefix);code(257);
      if(bits)emit(acc);
      buffer[head]=n-head-1;byte(0);
    }
    return {frame,finish(){byte(59);return buffer.slice(0,n)}};
  }

  async function encode(scene,options={},progress) {
    const {canvas,glass,sweepMask,cursor,grid}=scene;
    if(!glass || !cursor.length)throw Error('Aktifkan mode animate pada renderer.');
    const {width:w,height:h}=canvas;
    const {seconds=6,blinks=6,sweep=0.6}=options;
    if(!Number.isFinite(seconds)||seconds<3||seconds>12||!Number.isInteger(blinks)||
       blinks<1||blinks>2*seconds||!Number.isFinite(sweep)||sweep<0||sweep>2)
      throw Error('Periksa seconds (3–12), blinks (1–2× durasi), dan sweep (0–2).');
    const {palette,pixels,nearest}=quantize(canvas.getContext('2d').getImageData(0,0,w,h).data);
    const output=writer(w,h,palette);
    // Smooth the near-black midtone to avoid encoding grain as motion.
    const black=nearest(2,26,6);
    for(let i=0;i<pixels.length;i++){
      const [r,g,b]=palette[pixels[i]];
      if(r<9 && g>=19 && g<=31 && b<12) pixels[i]=black;
    }
    const beam=cursor.map(([i,a])=>{
      const [r,g,b]=palette[pixels[i]];
      return [i,nearest(r+(235-r)*a,g+(255-g)*Math.min(1,1.36*a),b+(191-b)*a)];
    });
    // Use discrete phosphor tones, preserving the existing hue and contrast.
    // Each tile is lit only on its own row. The dark spaces between dots stay dark.
    const lit=new Uint8Array(256*4);
    for(let c=1;c<palette.length;c++){
      const [r,g,b]=palette[c];
      for(let j=0;j<4;j++){
        const k=sweep*[0,.15,.49,1][j];
        const gain=k*(g<50 ? 24 : 27);
        const target=nearest(Math.min(255,r+gain*.23),Math.min(255,g+gain),Math.min(255,b+gain*.15));
        const [rr,gg,bb]=palette[target];
        const suitable=gg>=g && gg-g<=gain+5 && Math.abs(rr-r)<=gain*.4+5 && Math.abs(bb-b)<=gain*.4+5;
        lit[256*j+c]=j && g<222 && g>10 && suitable ? target : c;
      }
    }
    const image=pixels.slice();
    const frames=sweep===0?2*blinks:2*blinks*Math.ceil((grid.rows+1)/blinks);
    const tick=f=>Math.round(100*seconds*f/frames);
    for(let frame=0;frame<frames;frame++){
      image.set(pixels);
      const phase=Math.min(frame,frames-frame);
      // The first frame is the static backing for GIF disposal mode 3.
      // Each successive step advances by at most one entire ASCII row.
      const row=phase-1-Math.floor((frames/2-grid.rows-1)/2);
      if(sweep>0 && row>=0 && row<grid.rows){
        for(let i=0;i<pixels.length;i++){
          if(glass[i]===row) image[i]=lit[256*sweepMask[i]+pixels[i]];
        }
      }
      if(frame%(frames/blinks)<frames/blinks/2)for(const [i,c] of beam)image[i]=c;
      output.frame(image,tick(frame+1)-tick(frame),frame===0);
      if(progress && frame%4===0) await progress(frame/frames);
    }
    return output.finish();
  }
  return {encode};
})();
if(typeof module!=='undefined')module.exports=GIF;
