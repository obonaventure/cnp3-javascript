var window = {}; var document;
load("sphinx_protodemo/static/abp.js");
var P = window.ProtoDemo, bad=0, N=0;
for (var n=1;n<=8;n++) for (var k=0;k<=n;k++) for (var m=0;m<=n;m++) for (var s=0;s<20;s++){
  var seedrng=s; // arbitrary drop sets
  var d=[],a=[],i; for(i=0;i<n;i++){ if(((s*7+i*3)%n)<k && d.length<k) d.push(i); }
  for(i=0;i<n;i++){ if(((s*5+i*11)%n)<m && a.length<m) a.push(i); }
  var r=P.simulateABP({packets:n,delay:100,timeout:300,seed:1,dropData:d,dropAck:a});
  var exp=n*200+(d.length+a.length)*300; N++;
  if(!r.completed||r.endTime!==exp){bad++; if(bad<5)print("bad",n,JSON.stringify(d),JSON.stringify(a),r.endTime,exp)}
}
print("runs",N,"bad",bad);
