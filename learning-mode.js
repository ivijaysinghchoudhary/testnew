(function(){
"use strict";
if(window.TradingLearning)return;
const L=window.TradingLearning={};
L.key="tradingLearningProgress";
L.modules=[
{id:"A",name:"Market Reading",desc:"Read structure, breakouts and market transitions."},
{id:"B",name:"Indicator Understanding",desc:"Interpret indicators alongside price."},
{id:"C",name:"Signal Reasoning",desc:"Examine supporting and conflicting evidence."},
{id:"D",name:"Trade Management",desc:"Practice risk and position calculations."},
{id:"E",name:"Post-Market Learning",desc:"Review decisions and build a daily journal."}
];
L.levels=["Beginner","Intermediate","Advanced"];
L.indicators=[
["India VIX","Expected annualised volatility over 30 calendar days.","High suggests wider expected swings; low suggests narrower swings.","It does not predict direction or a specific option premium.","Compare volatility with actual candle ranges and option spreads.","Avoid using a delayed reading or a 30-day measure as an intraday forecast."],
["PCR","Put open interest divided by call open interest for the selected chain.","High means relatively more put OI; low means relatively more call OI.","OI can reflect hedging and writing, with different expiries giving different ratios.","Compare the same expiry with price structure and changes in OI.","Avoid interpreting stale chains or a tiny call denominator."],
["SMR","This dashboard scales PCR from 0 to 100 using a fixed mapping.","Higher scores correspond to higher PCR under this mapping.","It is a transformation of PCR and adds no independent evidence.","Check the underlying PCR and price action together.","Avoid treating the dashboard thresholds as validated probabilities."],
["ATR","Average true range measures recent price ranges including gaps.","High means larger recent ranges; low means quieter action.","ATR is directionless and can lag sudden changes.","Compare the breakout distance with recent ATR and structure.","Avoid comparing raw ATR across different price scales or timeframes."],
["RSI","Relative strength index measures recent gains against losses.","High readings indicate strong recent gains; low readings indicate strong losses.","Strong trends can stay overbought or oversold for a long time.","Check whether price holds support or resistance before interpreting divergence.","Avoid treating a threshold crossing alone as a reversal."],
["VWAP","Volume-weighted average price weights traded prices by volume.","Price above or below VWAP shows position relative to the session average.","Index volume may be unavailable and an average-price proxy can differ from VWAP.","Look for acceptance or rejection around the level with price structure.","Avoid trusting a proxy as actual traded-volume VWAP."],
["Market breadth","Breadth compares advancing and declining constituents.","Broad advances suggest participation; broad declines suggest weakness.","A few large index weights can move the index against breadth.","Compare breadth with index structure and constituent coverage.","Avoid incomplete or stale constituent data."],
["Volume","Volume counts traded units over a period.","High volume indicates activity; low volume indicates quieter trading.","Opening auctions and expiry activity can inflate comparisons.","Compare a breakout with typical volume at the same time of day.","Avoid assuming index tick counts are traded volume."],
["Open Interest","OI counts outstanding derivative contracts.","High OI indicates more outstanding positions; changes show net creation or closure.","Every contract has a buyer and seller, so OI alone gives no direction.","Compare price, OI changes and expiry together.","Avoid treating large OI strikes as guaranteed support or resistance."],
["Option chain","A chain lists contracts by strike and expiry with quotes and activity.","Tight spreads suggest easier execution; wide spreads suggest higher friction.","Last traded prices may be stale and displayed size can disappear.","Compare bid, ask, timestamp and liquidity with underlying structure.","Avoid relying on stale quotes or a contract with no executable bid."]
];
L.bank={
A:[
["NIFTY moves 24,100 → 24,140 → 24,180, with pullbacks holding 24,130 then 24,160.","What structure fits?","Higher highs and higher lows","A range","A confirmed downtrend","Higher swing lows and highs support an uptrend.","A range needs repeated boundaries.","A downtrend needs lower swing highs and lows."],
["NIFTY crosses 24,200 resistance, then closes back at 24,170 inside the prior range.","What is the key observation?","Breakout failure is possible","The breakout is guaranteed","Support has certainly broken","The close back inside weakens the breakout.","One crossing cannot guarantee continuation.","The described level was resistance."],
["NIFTY opens above yesterday’s high, then repeatedly closes below it while breadth weakens.","What deserves attention?","The gap may be failing","The gap guarantees a trend","The opening price no longer matters","Acceptance above the prior high has failed.","A gap alone does not confirm a trend.","The opening level provides useful context."]
],
B:[
["India VIX rises from 13 to 18 while NIFTY moves sideways.","What can VIX tell you?","Expected volatility increased","NIFTY must fall","A put will certainly profit","VIX describes expected movement, not direction.","Volatility does not specify direction.","Option profit also depends on price, IV and time."],
["PCR rises from 0.8 to 1.2 while NIFTY breaks support.","How should you interpret this?","Price and PCR conflict","PCR guarantees a rally","Ignore price entirely","PCR can reflect hedging; price still matters.","A high PCR does not guarantee a rally.","Price structure is essential."],
["SMR rises as PCR rises, and the dashboard shows both as bullish.","How many independent observations are these?","One underlying PCR observation","Two independent confirmations","Three confirmations","SMR is a fixed transformation of PCR in this dashboard.","Counting both doubles the same information.","No third observation is supplied."]
],
C:[
["A dashboard setup shows bullish momentum and breadth, but price is below the session average.","What is the conflict?","Trend context weakens the bullish case","All factors agree","Breadth proves the entry","Price below the average adds contrary evidence.","The inputs disagree.","Breadth cannot establish an entry alone."],
["A PE setup remains visible as the score turns neutral; price has not crossed its invalidation level.","What does visibility establish?","The original setup persists","A fresh PE entry is guaranteed","The grade is a win probability","Persistence preserves the setup; entry checks still matter.","A fresh entry needs current checks.","Grades are heuristic."],
["NIFTY breaks resistance on one candle, but the next completed candle closes inside the range and breadth falls.","Which reasoning is strongest?","Recheck the breakout and consider no trade","Ignore the close","Treat the first break as certainty","The close and breadth challenge continuation.","The latest completed candle matters.","Breakouts can fail."]
],
D:[
["Hypothetical entry ₹100, stop ₹70, target ₹160. Ignore costs.","What is reward per rupee of planned risk?","2","1","3","Reward is 60 and risk is 30, giving 2:1.","1:1 would require equal distances.","3:1 confuses total target price with gain."],
["Hypothetical capital ₹100,000, risk budget ₹1,000, risk per unit ₹25, lot size 20.","How many whole lots fit the planned risk budget?","2","1","4","Each lot risks ₹500, so two fit.","One uses only half the budget.","Four would risk ₹2,000."],
["A hypothetical position gaps through its stop during a fast market.","What should your review record?","Actual fill and slippage","Assume the stop filled exactly","Increase size to recover","Stops can execute worse than planned.","A stop price does not guarantee a fill.","Increasing risk does not fix execution."]
],
E:[
["Your hypothetical trade lost money after you followed a documented plan and risk limit.","How should you review it?","Assess process and outcome separately","A loss proves the process was wrong","A loss proves the process was right","Review evidence and execution independently of P&L.","One outcome cannot establish quality.","Following a plan still warrants review."],
["A hypothetical winning trade exceeded your planned position size.","What needs review?","The sizing violation","Nothing because it won","Only the market direction","Risk discipline matters even after a win.","Profit can conceal excessive risk.","Sizing is an independent concern."],
["At close you notice three entries were taken without the planned confirmation.","What is a useful next step?","Record the pattern and define a check","Delete the losing entries","Judge only total profit","A process check addresses the repeated mistake.","Deleting records biases review.","Profit alone misses the rule violations."]
]};
L.extraB=[
["ATR is 45 points and a breakout travels 5 points.","What does the small move establish?","Little by itself","A strong trend","A guaranteed reversal"],
["RSI is 78 during a strong uptrend.","What is the best interpretation?","Momentum is strong; reversal is uncertain","Sell immediately","Price must fall"],
["Price is above VWAP with low traded volume.","What should you check?","Whether participation supports the move","A guaranteed rally","The next candle in advance"],
["NIFTY rises while most constituents fall.","What might explain the divergence?","Large weights can drive the index","All stocks are rising","Breadth must be correct without checks"],
["A breakout occurs on lower volume than usual for this time.","What is prudent?","Check participation and price acceptance","Assume a strong breakout","Volume predicts direction alone"],
["Call OI rises near a strike.","What can OI alone establish?","More outstanding contracts","All traders are bearish","A guaranteed ceiling"],
["An option last traded at ₹120 but bid is ₹105 and ask ₹130.","What matters for execution?","The spread and quote time","The last price guarantees a fill","Only the strike number"]
];
L.level="Beginner";L.module=null;L.index=0;L.opened=false;L.initialized=false;L.answer=null;
L.load=()=>{
  const blank={modules:{},attempts:0,correct:0,topics:{},level:"Beginner",days:[]};
  try{const p=JSON.parse(localStorage.getItem(L.key)||"null");return p?{...blank,...p}:blank;}catch{return blank;}
};
L.progress=L.load();L.level=L.levels.includes(L.progress.level)?L.progress.level:"Beginner";
L.save=()=>{try{localStorage.setItem(L.key,JSON.stringify(L.progress));}catch{L.notice("Progress could not be saved on this device.");}};
L.el=(tag,text,cls)=>{const e=document.createElement(tag);if(text!=null)e.textContent=text;if(cls)e.className=cls;return e;};
L.button=(text,fn)=>{const b=L.el("button",text,"tl-btn");b.type="button";b.addEventListener("click",fn);return b;};
L.notice=text=>{const n=document.getElementById("tlNotice");if(n)n.textContent=text;};
L.readDashboard=()=>{
  const read=id=>(document.getElementById(id)?.textContent||"").trim();
  return {direction:read("sigDirection"),reason:read("sigReason"),spot:read("si-spot"),time:read("si-time"),updated:read("lastUpdated"),history:read("sigLog")};
};
L.styles=()=>{
 const st=L.el("style");
 st.textContent=[
 "body.tl-open{overflow:hidden}body.tl-open > :not(#tlLearningRoot){visibility:hidden!important;pointer-events:none!important}",
 "#tlLearningRoot{position:fixed;inset:0;z-index:2147483000;overflow:auto;background:#101827;color:#e5edf7;font:16px/1.5 system-ui,sans-serif;visibility:visible}",
 "#tlLearningRoot[hidden]{display:none}#tlLearningRoot *{box-sizing:border-box}",
 "#tlLearningRoot .tl-wrap{max-width:1050px;margin:auto;padding:clamp(16px,4vw,40px)}",
 "#tlLearningRoot h1,#tlLearningRoot h2,#tlLearningRoot h3{color:#f8fafc;margin:0 0 12px;line-height:1.25}",
 "#tlLearningRoot p{margin:8px 0 16px;color:#c6d3e3}#tlLearningRoot .tl-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(240px,100%),1fr));gap:14px;margin:18px 0}",
 "#tlLearningRoot .tl-card{background:#1b293d;border:1px solid #33465e;border-radius:14px;padding:18px;margin-bottom:12px}",
 "#tlLearningRoot .tl-btn,#tlOpen{border:1px solid #4c6887;border-radius:9px;background:#213b56;color:#f1f7ff;padding:10px 15px;font:600 15px system-ui;cursor:pointer}",
 "#tlLearningRoot .tl-btn:hover,#tlOpen:hover{background:#315778}#tlLearningRoot button:focus-visible,#tlOpen:focus-visible{outline:3px solid #67e8f9;outline-offset:2px}",
 "#tlLearningRoot .tl-row{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:12px 0}",
 "#tlLearningRoot .tl-option{display:block;padding:10px;border:1px solid #3b5068;border-radius:8px;margin:8px 0;cursor:pointer}",
 "#tlLearningRoot textarea,#tlLearningRoot select{width:100%;background:#111d2e;color:#f8fafc;border:1px solid #49617d;border-radius:8px;padding:10px;font:inherit}",
 "#tlLearningRoot .tl-muted{color:#a9bdd2;font-size:14px}#tlLearningRoot .tl-accent{color:#67e8f9;font-weight:700}",
 "#tlOpen{margin:10px 16px;position:relative;z-index:2}#tlOpen[hidden]{display:none}"
 ].join("");
 document.head.append(st);
};
L.render=()=>{
 const root=document.getElementById("tlLearningRoot");root.replaceChildren();
 const wrap=L.el("div",null,"tl-wrap");root.append(wrap);
 const row=L.el("div",null,"tl-row");row.append(L.button("Back to Dashboard",()=>L.close()),L.el("span","TRADING CLASSROOM","tl-accent"));wrap.append(row);
 const notice=L.el("div");notice.id="tlNotice";notice.setAttribute("role","status");wrap.append(notice);
 if(!L.module){L.home(wrap);return;}
 L.exercise(wrap);
};
L.home=wrap=>{
 wrap.append(L.el("h1","Learning Mode"),L.el("p","Practice reading the market independently. Scenarios are educational and do not place trades."));
 const p=L.progress,card=L.el("section",null,"tl-card");
 card.append(L.el("h2","Your progress"),L.el("p",p.attempts+" attempts · "+(p.attempts?Math.round(p.correct/p.attempts*100):0)+"% correct · "+Object.keys(p.modules).length+"/5 modules completed"));
 const weak=Object.entries(p.topics).filter(([,v])=>v.wrong>0).sort((a,b)=>b[1].wrong-a[1].wrong).map(([k])=>k);
 card.append(L.el("p","Practice next · "+(weak.join(", ")||"Complete an exercise to identify topics"),"tl-muted"));
 card.append(L.el("p","Learning days · "+p.days.length+" · Current level · "+L.level,"tl-muted"));
 const sel=L.el("select");sel.setAttribute("aria-label","Difficulty");L.levels.forEach(v=>{const o=L.el("option",v);o.value=v;sel.append(o);});sel.value=L.level;
 sel.onchange=()=>{L.level=sel.value;L.progress.level=L.level;L.save();L.render();};card.append(sel);wrap.append(card);
 const grid=L.el("div",null,"tl-grid");
 L.modules.forEach(m=>{const c=L.el("article",null,"tl-card");c.append(L.el("div","Module "+m.id,"tl-accent"),L.el("h2",m.name),L.el("p",m.desc),L.button(p.modules[m.id]?"Practice again":"Start module",()=>{L.module=m.id;L.index=0;L.render();}));grid.append(c);});wrap.append(grid);
};
L.question=()=>{
 const id=L.module,n=L.levels.indexOf(L.level);
 if(id==="B"){
   const i=L.index%10;
   if(i>=3){const v=L.indicators[i],q=L.extraB[i-3];return [q[0],q[1],q[2],q[3],q[4],"Interpret "+v[0]+" alongside price and verify data quality.","One indicator cannot establish a trade.","A single indicator cannot establish a trade.",v[0]];}
   return [...L.bank.B[i],"Indicator interpretation"];
 }
 const q=L.bank[id][(n+L.index)%3];return [...q,L.modules.find(m=>m.id===id).name];
};
L.exercise=wrap=>{
 const m=L.modules.find(x=>x.id===L.module),q=L.question(),n=L.levels.indexOf(L.level);
 wrap.append(L.button("Classroom home",()=>{L.module=null;L.render();}),L.el("h1",m.name),L.el("p",L.level+" · Exercise "+(L.index+1)+" · Hypothetical scenario","tl-muted"));
 const c=L.el("section",null,"tl-card");c.append(L.el("h2",q[0]));
 if(L.module==="C"||L.module==="E"){
   const snap=L.readDashboard(),d=L.el("details");d.append(L.el("summary","Read dashboard display snapshot"));
   d.append(L.el("p","Displayed information only. Freshness and historical completeness are unverified.","tl-muted"));
   d.append(L.el("p",L.module==="C"?[snap.direction,snap.reason,snap.time].join(" · "):snap.history.slice(0,1800)||"No displayed history."));
   c.append(d);
 }
 if(L.module==="A"&&L.index===0){
   const chart=L.el("div",null,"tl-row");chart.setAttribute("aria-label","Hypothetical NIFTY price path");
   [35,55,44,69,57,82].forEach((v,i)=>{const bar=L.el("span",String(i+1),"tl-muted");bar.style.cssText="display:inline-flex;align-items:end;justify-content:center;width:32px;height:"+v+"px;background:#28597a;border-radius:5px";chart.append(bar);});c.append(chart);
 }
 c.append(L.el("p",q[1]));
 const form=L.el("form"),choices=[q[2],q[3],q[4]],order=[0,1,2].sort((a,b)=>((a+L.index+n+1)%3)-((b+L.index+n+1)%3));
 order.forEach(i=>{const lab=L.el("label",null,"tl-option"),r=L.el("input");r.type="radio";r.name="tlChoice";r.value=String(i);r.required=true;lab.append(r,document.createTextNode(" "+choices[i]));form.append(lab);});
 const prompt=L.el("label","Explain your reasoning and what you would do next.");const reason=L.el("textarea");reason.rows=3;reason.required=true;reason.minLength=8;prompt.append(reason);form.append(prompt);
 const submit=L.el("button","Reveal explanation","tl-btn");submit.type="submit";form.append(submit);c.append(form);wrap.append(c);
 form.onsubmit=e=>{
   e.preventDefault();const pick=Number(new FormData(form).get("tlChoice"));if(reason.value.trim().length<8){reason.setCustomValidity("Add a short explanation.");reason.reportValidity();reason.oninput=()=>reason.setCustomValidity("");return;}
   const correct=pick===0,p=L.progress,topic=q[8];
   p.attempts++;if(correct)p.correct++;p.topics[topic]??={wrong:0};if(!correct)p.topics[topic].wrong++;
   const day=new Date().toLocaleDateString("en-CA");if(!p.days.includes(day))p.days.push(day);
   L.save();form.querySelectorAll("input,textarea,button").forEach(x=>x.disabled=true);
   const f=L.el("section",null,"tl-card");f.append(L.el("h2",correct?"Correct choice":"Review the reasoning"),L.el("p",q[5]));
   f.append(L.el("p",choices[1]+" · "+q[6]),L.el("p",choices[2]+" · "+q[7]),L.el("p","Takeaway · Combine evidence and respect uncertainty.","tl-accent"));
   if(L.module==="B"){const v=L.indicators[L.index%10];f.append(L.el("h3",v[0]));v.slice(1).forEach(t=>f.append(L.el("p",t)));}
   const review=L.el("label",null,"tl-option"),check=L.el("input");check.type="checkbox";review.append(check,document.createTextNode(" My reasoning used evidence and acknowledged risk or uncertainty."));check.onchange=()=>{const t=L.progress;t.reasoningChecks??={};t.reasoningChecks[topic]=(t.reasoningChecks[topic]||0)+(check.checked?1:-1);L.save();};f.append(review,L.el("p","Reasoning is self-reviewed against the explanation.","tl-muted"));
   f.append(L.button("Next exercise",()=>{L.index++;const limit=L.module==="B"?10:3;if(L.index>=limit){p.modules[L.module]=true;L.save();L.module=null;}L.render();}));wrap.append(f);f.scrollIntoView({block:"nearest"});
 };
};
L.show=()=>{
 if(L.opened)return;L.opened=true;L.scroll=window.scrollY;
 const root=document.getElementById("tlLearningRoot");root.hidden=false;
 L.inert=[];for(const el of document.body.children){if(el!==root&&el.tagName!=="SCRIPT"&&el.tagName!=="STYLE"){L.inert.push([el,el.inert]);el.inert=true;}}
 document.body.classList.add("tl-open");L.module=null;L.render();root.scrollTop=0;root.focus();
};
L.hide=()=>{
 if(!L.opened)return;L.opened=false;document.body.classList.remove("tl-open");
 document.getElementById("tlLearningRoot").hidden=true;
 for(const [el,old] of L.inert||[])el.inert=old;
 window.scrollTo(0,L.scroll||0);document.getElementById("tlOpen")?.focus();
};
L.close=()=>{if(history.state?.tradingLearning)history.back();else L.hide();};
L.init=()=>{
 if(L.initialized)return;L.initialized=true;
 try{
  const b=document.getElementById("tlOpen"),root=document.getElementById("tlLearningRoot");if(!b||!root)return;
  L.styles();b.hidden=false;b.addEventListener("click",()=>{try{history.pushState({...history.state,tradingLearning:true},"",location.href);}catch{}L.show();});
  window.addEventListener("popstate",()=>{try{history.state?.tradingLearning?L.show():L.hide();}catch{L.hide();}});
  if(history.state?.tradingLearning)L.show();
 }catch(e){console.warn("Learning Mode unavailable",e);L.hide();}
};
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",L.init,{once:true});else L.init();
})();

