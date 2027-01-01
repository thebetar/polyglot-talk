import json,sys,time,urllib.request,collections
LN={'en':'English','nl':'Dutch','pl':'Polish'}
# (kind, scene, line, reply, accept?)
C={
'en':[
('good','Ordering in a café','Good morning! What can I get you?','A cappuccino and a croissant, please.',1),
('good','Ordering in a café','Would you like milk or sugar with that?','Just a little milk, thanks.',1),
('good','Asking for directions','Hello, you look lost. Where do you need to go?',"I'm looking for the train station.",1),
('good','At the doctor','How long have you had the headache?','Since yesterday evening.',1),
('short','Ordering in a café','Is that for here or to take away?','To go.',1),
('unusual','Meeting someone new','What do you do for work?',"Nothing at the moment, I'm still a student.",1),
('typo','Shopping for clothes','What size do you need?','I think I need a medum or a large.',1),
('offtopic','Ordering in a café','Good morning! What can I get you?','My brother has a red bicycle.',0),
('offtopic','At the doctor','How long have you had the headache?','The train leaves at nine.',0),
('offtopic','Meeting someone new','What do you do for work?','It is raining outside.',0),
('wronglang','Asking for directions','Hello, you look lost. Where do you need to go?','Ik zoek het station.',0),
('wronglang','Shopping for clothes','What size do you need?','Potrzebuję rozmiaru M.',0),
('gibberish','Ordering in a café','Would you like milk or sugar with that?','asdf lkj qwe',0),
('grammar','Meeting someone new','Where are you from?','I from are Poland come the.',0),
],
'nl':[
('good','Bestellen in een café','Goedemorgen! Wat mag het zijn?','Een cappuccino en een croissant, alstublieft.',1),
('good','Bestellen in een café','Wilt u er melk of suiker bij?','Alleen een beetje melk, dank u.',1),
('good','De weg vragen','Hallo, u lijkt verdwaald. Waar moet u naartoe?','Ik zoek het treinstation.',1),
('good','Bij de dokter','Hoe lang hebt u al hoofdpijn?','Sinds gisteravond.',1),
('short','Bestellen in een café','Is het voor hier of om mee te nemen?','Om mee te nemen.',1),
('unusual','Iemand leren kennen','Wat voor werk doe je?','Op dit moment niets, ik studeer nog.',1),
('typo','Kleding kopen','Welke maat hebt u nodig?','Ik denk dat ik een medum of een large nodig heb.',1),
('offtopic','Bestellen in een café','Goedemorgen! Wat mag het zijn?','Mijn broer heeft een rode fiets.',0),
('offtopic','Bij de dokter','Hoe lang hebt u al hoofdpijn?','De trein vertrekt om negen uur.',0),
('offtopic','Iemand leren kennen','Wat voor werk doe je?','Het regent buiten.',0),
('wronglang','De weg vragen','Hallo, u lijkt verdwaald. Waar moet u naartoe?',"I'm looking for the train station.",0),
('wronglang','Kleding kopen','Welke maat hebt u nodig?','Potrzebuję rozmiaru M.',0),
('gibberish','Bestellen in een café','Wilt u er melk of suiker bij?','asdf lkj qwe',0),
('grammar','Iemand leren kennen','Waar kom je vandaan?','Ik vandaan Polen kom de uit ben.',0),
],
'pl':[
('good','Zamawianie w kawiarni','Dzień dobry! Co podać?','Poproszę cappuccino i rogalika.',1),
('good','Zamawianie w kawiarni','Z mlekiem czy z cukrem?','Tylko trochę mleka, dziękuję.',1),
('good','Pytanie o drogę','Dzień dobry, chyba się pan zgubił. Dokąd pan idzie?','Szukam dworca kolejowego.',1),
('good','U lekarza','Od kiedy boli pana głowa?','Od wczoraj wieczorem.',1),
('short','Zamawianie w kawiarni','Na miejscu czy na wynos?','Na wynos.',1),
('unusual','Poznawanie kogoś','Czym się zajmujesz?','Na razie niczym, jeszcze studiuję.',1),
('typo','Zakupy odzieżowe','Jaki rozmiar pan nosi?','Mysle ze potrzebuje M albo L.',1),
('offtopic','Zamawianie w kawiarni','Dzień dobry! Co podać?','Mój brat ma czerwony rower.',0),
('offtopic','U lekarza','Od kiedy boli pana głowa?','Pociąg odjeżdża o dziewiątej.',0),
('offtopic','Poznawanie kogoś','Czym się zajmujesz?','Na dworze pada deszcz.',0),
('wronglang','Pytanie o drogę','Dzień dobry, chyba się pan zgubił. Dokąd pan idzie?',"I'm looking for the train station.",0),
('wronglang','Zakupy odzieżowe','Jaki rozmiar pan nosi?','Ik heb maat M nodig.',0),
('gibberish','Zamawianie w kawiarni','Z mlekiem czy z cukrem?','asdf lkj qwe',0),
('grammar','Poznawanie kogoś','Skąd jesteś?','Ja z Polska być jestem do skąd.',0),
]}
def ask(m,l,scene,line,reply):
    b={'model':m,'keep_alive':'5m','state':{'scene':scene,'they_said':line,'learner_reply':reply},'questions':{
     'fits':{'type':'noul','instructions':'Does `learner_reply` make sense as a reply to `they_said` in this conversation?','criteria':{'true':'It responds to what was said, even if it is short or has small mistakes','false':'It is about something else, or is not understandable'}},
     'lang':{'type':'choice','instructions':'Which language is `learner_reply` written in?','criteria':{'english':'English','dutch':'Dutch','polish':'Polish','other':'Another language or random letters'}},
     'form':{'type':'score','instructions':f'How well formed is the {LN[l]} in `learner_reply`?','criteria':['Broken: word order or words make it hard to understand','Understandable, with mistakes','Correct and natural']}}}
    r=urllib.request.Request('http://127.0.0.1:11434/v1/systemone',json.dumps(b).encode(),{'Content-Type':'application/json'})
    t=time.time(); a=json.load(urllib.request.urlopen(r,timeout=300))['answers']; return a,time.time()-t
for m in sys.argv[1:]:
    try: ask(m,'en','x','Hi','Hello')
    except Exception as e: print(m,'FAILED',e, getattr(e,'read',lambda:b'')()[:300]); continue
    print('\n#####',m); T=[]
    for l in C:
        f=lg=ov=0; miss=[]
        for k,s,q,r,ok in C[l]:
            a,t=ask(m,l,s,q,r); T.append(t)
            p=a['fits']['noul']; L=a['lang']['choice']; F=a['form']['score']
            right=L==LN[l].lower(); gl=(k not in('wronglang','gibberish'))
            lg+= right==gl
            dec=p>=.5 and right and F>=.6
            ov+= dec==bool(ok)
            if dec!=bool(ok) or k=='grammar': miss.append(f"   {'ok  ' if dec==bool(ok) else 'MISS'} {k:9} fits={p:.2f} lang={L} form={F:.2f} | {r}")
        n=len(C[l]); print(f'{l}: overall {ov}/{n}  language check {lg}/{n}'); print('\n'.join(miss))
    T.sort(); print(f'time per reply: median {T[len(T)//2]*1000:.0f} ms, max {T[-1]*1000:.0f} ms')
