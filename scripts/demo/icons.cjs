// Export the approved artwork at browser sizes, without tracing or changing its colours.
const {chromium}=require('playwright');
const {readFileSync,writeFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const path=require('node:path');
const directory=path.resolve(__dirname,'../../assets/brand/mehdelo');
const source=readFileSync(path.join(directory,'original.png'));
if(createHash('sha256').update(source).digest('hex')!=='6f6eabd67f4d06e08a4e23400daa04bb742415edb383cbf9f974460d42bf33fb'){
  throw Error('Unexpected artwork. Check the symbol boundaries before exporting.');
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined,
    ...(process.platform==='darwin'?{chromiumSandbox:true}:{}),
    args:['--disable-background-networking','--no-proxy-server']});
  try{
    const page=await browser.newPage();
    await page.context().setOffline(true);
    const files=await page.evaluate(async data=>{
      const img=new Image();
      img.src='data:image/png;base64,'+data;
      await img.decode();
      const outputs={};
      function png(name,w,h,paint){
        const canvas=document.createElement('canvas');
        canvas.width=w;canvas.height=h;
        const ctx=canvas.getContext('2d',{alpha:false});
        ctx.imageSmoothingQuality='high';
        ctx.fillStyle='white';ctx.fillRect(0,0,w,h);
        paint(ctx);
        outputs[name+'.png']=canvas.toDataURL('image/png').split(',')[1];
      }
      png('logo',576,192,ctx=>ctx.drawImage(img,0,0,576,192));
      // The left-hand mark is entirely inside this rectangle. Leave the wordmark out.
      // For maskable icons the rectangle's diagonal fits the central 80% safe circle.
      function icon(name,size,span){
        const scale=size/span;
        png(name,size,size,ctx=>ctx.drawImage(img,66,117,600,450,
          (size-600*scale)/2,(size-450*scale)/2,600*scale,450*scale));
      }
      for(const size of [16,32])icon('favicon-'+size,size,600);
      icon('touch-180',180,684);
      for(const size of [192,512])icon('app-'+size,size,660);
      icon('maskable-512',512,950);
      return outputs;
    },source.toString('base64'));
    for(const [name,data] of Object.entries(files))writeFileSync(path.join(directory,name),Buffer.from(data,'base64'));
    console.log(Object.keys(files).length+' PNG exports');
  }finally{await browser.close();}
})().catch(err=>{console.error(err.message.slice(0,200));process.exitCode=1;});
