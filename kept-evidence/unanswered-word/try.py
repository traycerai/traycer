# try.py <held-window-rule.ts>: for an unanswered edit, the confirmed copy may be proved by position too.
import sys
p=sys.argv[1]; s=open(p).read()
a='  if (requirement.offered) return { kind: "unanswered", covered: covered() };\n\n'; assert s.count(a)==1; s=s.replace(a,'')
b='  if (verdict === "holds") return { kind: "proved", placement: "by-word" };\n'; assert s.count(b)==1
s=s.replace(b,'  if (requirement.offered)\n    return {\n      kind: "unanswered",\n      covered: verdict === "holds" || covered(),\n    };\n'+b)
open(p,"w").write(s)
