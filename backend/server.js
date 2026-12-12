import express from "express";
import cors from "cors";
import { spawn } from "node:child_process";
import { URL, isIP } from "node:url";
import dns from "node:dns/promises";

const app=express();
app.use(express.json({limit:"32kb"}));
const origins=(process.env.ALLOWED_ORIGINS||"https://global-rx.vercel.app").split(",").map(x=>x.trim());
app.use(cors({origin(o,cb){if(!o||origins.includes(o))return cb(null,true);cb(new Error("Origin not allowed"));}}));
const PORT=process.env.PORT||10000;
async function safeUrl(raw){
 let u;try{u=new URL(raw)}catch{throw new Error("URL inválida")}
 if(!["http:","https:"].includes(u.protocol)||u.username||u.password)throw new Error("Solo se permiten URL HTTP/HTTPS públicas");
 const privateIp=a=>a==="::1"||a==="::"||/^127\.|^10\.|^192\.168\.|^169\.254\.|^172\.(1[6-9]|2\d|3[01])\./.test(a)||/^fc|^fd|^fe80:/i.test(a);
 if(u.hostname==="localhost"||u.hostname.endsWith(".local")||privateIp(u.hostname))throw new Error("Host no permitido");
 if(!isIP(u.hostname)){const rs=await dns.lookup(u.hostname,{all:true}).catch(()=>[]);if(!rs.length||rs.some(r=>privateIp(r.address)))throw new Error("Destino no permitido");}
 return u.toString();
}
app.get("/health",(q,s)=>s.json({ok:true,service:"global-rx-backend"}));
app.post("/api/verify",async(q,s)=>{
 try{
  const url=await safeUrl(q.body?.url);
  const p=spawn("yt-dlp",["--dump-single-json","--no-warnings","--no-playlist",url]);
  let out="",err="";p.stdout.on("data",d=>{out+=d.toString();if(out.length>2000000)p.kill()});p.stderr.on("data",d=>err+=d.toString());
  p.on("close",code=>{if(code!==0)return s.status(422).json({error:"No se pudo analizar el enlace",detail:err.slice(-1000)});try{const v=JSON.parse(out);s.json({id:v.id,title:v.title,thumbnail:v.thumbnail,duration:v.duration,extractor:v.extractor,formats:(v.formats||[]).filter(f=>f.vcodec!=="none").map(f=>({format_id:f.format_id,ext:f.ext,height:f.height})).slice(-40)})}catch{s.status(502).json({error:"Respuesta inválida del analizador"})}});
 }catch(e){s.status(400).json({error:e.message})}
});
app.get("/api/download",async(q,s)=>{
 try{
  const url=await safeUrl(q.query.url),audio=q.query.type==="audio";
  const quality=["1080","720","480"].includes(q.query.quality)?q.query.quality:null;
  const fmt=audio?["-x","--audio-format","mp3","--audio-quality","0"]:["-f",quality?"bv*[height<="+quality+"]+ba/b[height<="+quality+"]":"bv*+ba/b","--merge-output-format","mp4"];
  const p=spawn("yt-dlp",["--no-playlist","--no-warnings","--restrict-filenames",...fmt,"-o","-",url]);
  s.setHeader("Content-Type",audio?"audio/mpeg":"video/mp4");
  s.setHeader("Content-Disposition",'attachment; filename="global-rx.'+(audio?"mp3":"mp4")+'"');
  p.stdout.pipe(s);let err="";p.stderr.on("data",d=>err+=d.toString());p.on("close",code=>{if(code!==0&&!s.headersSent)s.status(422).json({error:"Falló la descarga",detail:err.slice(-800)})});
  q.on("close",()=>{if(!s.writableEnded)p.kill("SIGTERM")});
 }catch(e){s.status(400).json({error:e.message})}
});
app.listen(PORT,"0.0.0.0",()=>console.log("Global_rx backend listening on "+PORT));
