import json,time,urllib.request
P={'person':'A tall woman with long red hair and glasses. She wears a green coat and a blue hat. She is smiling.','park':'A park on a sunny day. A boy is flying a red kite. A dog is sleeping under a tree. Two people sit on a bench.'}
C=[('person','English','What does she look like?','She is tall and has long red hair.',1),
('person','English','What does she look like?','She is short and has black hair.',0),
('person','Dutch','Hoe ziet ze eruit?','Ze heeft rood haar en een bril.',1),
('person','Dutch','Wat draagt ze?','Ze draagt een gele jurk.',0),
('person','Polish','Jak ona wygląda?','Ma długie rude włosy i nosi okulary.',1),
('person','Polish','W co jest ubrana?','Ma na sobie czarną sukienkę.',0),
('park','English','What is the dog doing?','It sleep under the tree.',1),
('park','Dutch','Wat doet de hond?','De hond zwemt in het water.',0),
('park','Dutch','Wat zie je?','Ik zie een jongen met een rode vlieger.',1),
('park','Polish','Co robi pies?','Pies śpi pod drzewem.',1),
('park','Polish','Co widzisz na obrazku?','Widzę dwa koty na dachu.',0)]
for m in ['nemotron-3.5-decision:8b','d1']:
    n=0
    for k,l,q,r,ok in C:
        b={'model':m,'keep_alive':'5m','state':{'picture':P[k],'they_said':q,'learner_reply':r},'questions':{'fits':{'type':'noul','instructions':'Does `learner_reply` make sense as a reply to `they_said`, and does it agree with `picture`?','criteria':{'true':'It answers what was asked and matches the picture, even if it is short or has small mistakes','false':'It contradicts the picture, is about something else, or is not understandable'}}}}
        a=json.load(urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:11434/v1/systemone',json.dumps(b).encode(),{'Content-Type':'application/json'}),timeout=90))
        p=a['answers']['fits']['noul']; g=(p>=.5)==bool(ok); n+=g
        print('ok  ' if g else 'MISS',f'{p:.2f} want={ok} {l}: {r}')
    print(m,n,'/',len(C))
