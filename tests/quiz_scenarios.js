var window = {}; var document;
load("sphinx_protodemo/static/abp.js");
var P=window.ProtoDemo, bad=0, N=0;
[P.simulateGBN,P.simulateSR].forEach(function(fn,fi){
 for (var n=2;n<=10;n++) for (var sw=1;sw<=4;sw++) for (var s=0;s<40;s++){
  var d=[],a=[]; for(var i=0;i<n;i++){ if((s*7+i*3)%5===0) d.push(i); if((s*5+i*11)%4===0) a.push(i); }
  var r=fn({packets:n,delay:100,interval:20,sw:sw,rw:sw,bits:4,timeout:200+sw*20+20,seed:s,dropData:d,dropAck:a});
  N++; var dl=r.tx.filter(function(x){return x.kind=="D"&&x.lost}).length, al=r.tx.filter(function(x){return x.kind=="A"&&x.lost}).length;
  if(!r.completed||r.stats.corrupt||dl!==d.length||al>a.length) {bad++; if(bad<5)print("bad",fi,n,sw,s,r.completed,dl,d.length,al,a.length)}
 }});
print("runs",N,"bad",bad);
