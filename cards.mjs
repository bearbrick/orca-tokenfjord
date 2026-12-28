import {fjord,pixels,orcaIcon} from './artwork.mjs'

const ink='#171520',white='#FFFCF6',aqua='#85f7e9',ice='#f3fbff',soft='#b0cede'
const font="Arial,'Microsoft YaHei UI','Microsoft YaHei','PingFang SC',sans-serif"
const bold="'Arial Black','Segoe UI',"+font
const mono="Consolas,'Courier New',"+font
const escape=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
function label(x,y,size,value,color,weight=600,width=0,anchor='start',family=font){
  const fit=width?` textLength="${width}" lengthAdjust="spacingAndGlyphs"`:''
  return `<text x="${x}" y="${y}" font-size="${size}" fill="${color}" font-weight="${weight}" font-family="${family}" text-anchor="${anchor}"${fit}>${escape(value)}</text>`
}
function rect(x,y,w,h,c,r=3){
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${c}"/>`
}
function compact(n,en){
  const units=en?['','K','M','B','T','Q']:['','万','亿','万亿','京']
  // Round the integer token count once, before converting to a decimal display.
  const total=BigInt(n),step=en?1000n:10000n
  let i=0,divisor=1n
  while(i<units.length-1&&total>=divisor*step){divisor*=step;i++}
  const hundredths=(total*100n+divisor/2n)/divisor
  if(hundredths===step*100n)return ['1',units[i+1]]
  return [String(Number(hundredths)/100),units[i]]
}
function headline(total,en,b){
  const [n,u]=compact(total,en),limit=b?566:552
  const width=fit(n,b?118:106,u.length>1?(b?521:498):limit)
  // Keep the six-character proportions for longer values and centre them vertically.
  const size=b?211:194,px=Math.round(size*Math.min(1,width*6/(limit*n.length)))
  const dy=Math.round((size-px)*.36),color=b?white:ice
  // Leave room for the pixel star beside a long two-character unit.
  const unitSize=b?(u.length>1&&n.length>=5?73:87):78
  return label(b?62:60,(b?385:421)-dy,px,n,color,b?900:800,width,'start',bold)+
    label((b?88:82)+width,(b?378:413)-dy,unitSize,u,color,b?750:700)
}
const fit=(s,px,max)=>Math.min(max,Math.round(s.length*px))
const best=values=>values.indexOf(Math.max(...values))

function header(c,en,b){
  const x=b?30:55,y=b?6:30,color=b?ink:ice
  const range=c.from.replaceAll('-','.')+' — '+c.to.slice(5).replace('-','.')+'  '+c.time
  return `<image x="${x}" y="${y}" width="106" height="106" href="${orcaIcon}"/>`+
    label(x+115,y+72,56,'Orca',color,800,133,'start',bold)+
    label(x+276,y+68,31,en?'TokenFjord · Plugin':'TokenFjord · 鲸湾插件',b?ink:'#cce5ef',600)+
    label(b?1555:1528,y+66,31,range,b?ink:'#def5fb',600,0,'end',mono)
}

function fjordChart(c,en){
  const ys=c.trend.map(([,amount])=>amount),peak=best(ys),max=ys[peak]
  const points=ys.map((v,i)=>[ys.length===1?799:Math.round(79+i*1440/(ys.length-1)),892-132*v/max])
  const path=points.map(([x,y])=>x+' '+y.toFixed(1)).join(' L')
  const unit=c.monthly?(en?'Monthly tokens':'每月 Token'):(en?'Daily tokens':'每日 Token')
  const tick=i=>c.monthly?(en?['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][+c.trend[i][0]-1]:c.trend[i][0]+' 月'):c.trend[i][0]
  let svg=label(78,731,31,unit,ice,700)+
    label(352,730,28,tick(peak)+(en?'  ·  Peak  ':'  ·  峰值 ')+compact(max,en).join(' '),soft,500)+
    rect(79,892,1440,2,'#29506a')
  if(ys.length>1)svg+=`<path d="M${path}V894H79Z" fill="url(#aWave)"/><path d="M${path}" fill="none" stroke="${aqua}" stroke-linejoin="round" stroke-width="5"/>`
  const ticks=new Set(Array.from({length:5},(_,i)=>Math.round((ys.length-1)*i/4)))
  for(const [i,[x,y]] of points.entries()){
    if(i===peak)svg+=`<circle cx="${x}" cy="${y}" r="17" fill="${aqua}" opacity=".24"/>`
    svg+=`<circle cx="${x}" cy="${y}" r="${i===peak?8:3.4}" fill="#bafff1"/>`
    if(ticks.has(i))svg+=label(x,948,25,tick(i),'#a6c5d5',500,0,x===79?'start':x===1519?'end':'middle',mono)
  }
  return svg
}
function dayCount(x,y,n,en,large){
  const digits=String(n).length,unit=en?(n===1?'day':'days'):'天'
  const size=large?(digits===3?119:143):66
  const width=large?digits*(digits===3?(en?65:73):93):digits*(digits===3?34:37)
  const unitSize=large?(en?34:45):(en?24:29)
  return label(x,y,size,n,large?ink:ice,large?850:700,width,'start',large?bold:font)+
    label(x+width+(large?12:8),y-4,unitSize,unit,large?ink:soft,600)
}
function whale(c,en){
  const year=c.to.slice(0,4)
  const model=c.models[0][0],tokens=en?'Attributed tokens':'已归属 Token'
  let svg=fjord+header(c,en,false)+
    label(76,219,38,en?'My '+year+' in AI':year+'   我的 AI 年报',aqua,700)+
    headline(c.total,en,false)
  if(model){
    svg+=label(418,218,31,'·  '+tokens,soft,500)+
      label(78,485,30,en?'Top public model':'公开模型榜首',soft)+
      label(en?346:280,485,34,model,ice,700,fit(model,19,406))
  }else svg+=label(78,485,32,tokens,soft,500)
  const metrics=[c.active,c.longest,c.sessions]
  for(const [i,value] of metrics.entries()){
    const x=76+i*214,s=String(value)
    if(i)svg+=rect(x-42,558,2,93,'#38516a')
    svg+=(i===2?label(x,602,66,s,ice,700,fit(s,37,213)):dayCount(x,602,value,en,false))+
      label(x,652,27,(en?['Active','Best streak','Sessions']:['活跃天数','最长连用','会话数'])[i],soft,500)
  }
  return svg+fjordChart(c,en)
}

// Round the distribution together so the displayed hundredths add to 100%.
function percentages(c){
  const exact=c.models.map(([,amount])=>amount/c.total*10000)
  const points=exact.map(Math.floor)
  const left=10000-points.reduce((a,b)=>a+b,0)
  const order=exact.map((n,i)=>[i,n-points[i]]).sort((a,b)=>b[1]-a[1])
  for(const [i] of order.slice(0,left))points[i]++
  return points.map(n=>n===0?'<0.01%':n===10000?(points.length===1?'100%':'>99.99%'):(n/100).toFixed(2)+'%')
}

function distribution(c,en){
  const labels=percentages(c)
  const colors=['#FFB549','#FF9ED2','#80F2CE','#B7AFFC']
  const first=c.models[0][0],name=first||(en?'Other':'其他')
  let svg=label(946,185,33,first?(en?'Top public model':'用量最高的公开模型'):(en?'Model mix':'模型分布'),white)+
    label(942,272,72,name,colors[0],800,fit(name,en||first?42:72,566),'start',bold)
  let offset=947
  for(const [i,[key,count]] of c.models.entries()){
    const x=947+i%2*300,y=418+Math.floor(i/2)*88,color=colors[i],ratio=count/c.total
    const model=key||(en?'Other':'其他'),width=ratio*(571-4*(c.models.length-1))
    const pct=labels[i]
    svg+=rect(offset,311,width,45,color,5)+rect(x,y-20,17,17,color,2)+
      label(x+29,y,25,model,white,550,fit(model,en||key?14:25,246))+
      label(x+27,y+43,39,pct,color,750)
    offset+=width+4
  }
  return svg
}

function party(c,en){
  const s=String(c.sessions)
  const peak=best(c.hours),max=c.hours[peak],hour=i=>String(i).padStart(2,'0')+':00'
  const columns=Math.max(15,Math.ceil(Math.sqrt(c.activity.length*4.8))),pitch=Math.min(22.5,334/columns)
  const rows=Math.ceil(c.activity.length/columns),height=Math.min(25,70/rows)
  let svg=pixels+header(c,en,true)+label(80,192,40,en?'Annual attributed tokens':'年度已归属 Token',white,750)+
    label(779,192,37,c.to.slice(0,4),ink,900,0,'middle',bold)+
    headline(c.total,en,true)+
    label(79,518,94,s,white,850,fit(s,61,338),'start',bold)+
    label(82,564,30,en?(c.sessions===1?'Session':'Sessions'):'会话数',white)+distribution(c,en)+
    label(76,675,34,en?'Active days':'活跃天数',ink,750)+
    dayCount(68,828,c.active,en,true)+
    label(500,675,34,en?'Best streak':'最长连用',ink,750)+
    dayCount(488,832,c.longest,en,true)+
    label(501,905,29,c.first+' — '+c.last,ink,750,0,'start',mono)+
    label(878,676,34,en?'Peak hour':'用量高峰',ink,750)+
    label(1523,679,45,hour(peak)+'–'+hour(peak+1),ink,900,0,'end',bold)
  for(const [i,active] of c.activity.entries()){
    svg+=rect(76+i%columns*pitch,861+Math.floor(i/columns)*height,pitch*.8,height*.79,active?ink:'#b0d240',pitch*.12)
  }
  for(const [i,count] of c.hours.entries()){
    const h=164*count/max
    if(count)svg+=rect(879+i*27,880-h,20,h,i===peak?'#3043EE':ink)
  }
  for(let i=0;i<=24;i+=6)svg+=label(879+i*26.75,924,24,String(i).padStart(2,'0'),ink,600,0,i===0?'start':i===24?'end':'middle',mono)
  return svg
}

// Identical SVG for the local image and the user-confirmed public artifact.
export function cardSvg(card,style,en){
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000" width="1600" height="1000">'+
    (style==='B'?party(card,en):whale(card,en))+'</svg>'
}
