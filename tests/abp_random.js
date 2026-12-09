var window = {}; var document;
load("sphinx_protodemo/static/abp.js");
var P = window.ProtoDemo, bad = 0, ok = 0;
[50,220,400].forEach(function(to){ for (var seed=0; seed<300; seed++){
  var r = P.simulateABP({packets:20,delay:100,lossData:.4,lossAck:.4,timeout:to,seed:seed});
  var del = r.marks.filter(function(m){return m.type=="deliver"}).map(function(m){return m.pkt});
  var exp=[]; for(var i=0;i<20;i++) exp.push(i);
  if(!r.completed || del.join()!=exp.join()){bad++; print("bad",seed,to,del.length)} else ok++;
}});
print("ok",ok,"bad",bad);
print(JSON.stringify(P.simulateABP({packets:3,delay:100,lossData:.3,lossAck:.3,timeout:220,seed:1}).stats));
