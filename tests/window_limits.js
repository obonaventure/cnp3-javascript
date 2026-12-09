var window = {}; var document;
load("sphinx_protodemo/static/abp.js");
var P = window.ProtoDemo, mism=[], tested=0;
function ok(fn,bits,sw,rw){ var any=false; for (var s=0;s<60;s++){ var r=fn({packets:20,delay:100,interval:20,sw:sw,rw:rw,bits:bits,lossData:.3,lossAck:.3,timeout:200+sw*20+20,seed:s}); if(!r.completed||r.stats.corrupt||r.stats.delivered!==20) any=true;} return !any; }
for (var bits=1;bits<=4;bits++){ var M=1<<bits;
  for (var sw=1;sw<=M;sw++){
    tested++; if (ok(P.simulateGBN,bits,sw,1)!==(sw+1<=M)) mism.push("GBN "+bits+" "+sw);
    for (var rw=1;rw<=M;rw++){ tested++; if (ok(P.simulateSR,bits,sw,rw)!==(sw+Math.max(sw,rw)<=M)) mism.push("SR bits="+bits+" sw="+sw+" rw="+rw); }
  }}
print("tested",tested,"mismatches",mism.length); print(mism.join("\n"));
