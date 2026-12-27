"""Private dashboard/API. Broker execution runs in `python -m copier.engine`."""
import hashlib
import hmac
import json
import math
import os
import re
import secrets
import threading
import time
from http.cookies import SimpleCookie
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse
from copier import store, oauth, instruments

DB=os.environ.get('DATABASE_PATH','data/copier.db')
ORIGIN=os.environ.get('APP_ORIGIN','http://localhost:8080').rstrip('/')
SECURE=ORIGIN.startswith('https://')
SESSION_TTL=365*24*60*60
ATTEMPTS={}
ATTEMPT_LOCK=threading.Lock()
PUBLIC=Path(__file__).parent/'public'
_ASSET_VERSION=None

def asset_version():
    """A token that changes whenever CSS or JS changes.

    Browsers kept serving the previous app.js after a deploy: the old response
    had no cache policy, so the browser applied heuristic freshness and never
    asked again. Versioning the URL makes the new file a different resource, so
    no stale copy can be reused no matter what was cached before.
    """
    global _ASSET_VERSION
    if _ASSET_VERSION is None:
        stamps=[]
        for name in ('style.css','app.js','landing.js','auth.css'):
            try:stamps.append(str(int((PUBLIC/name).stat().st_mtime)))
            except OSError:pass
        _ASSET_VERSION='-'.join(stamps) or '1'
    return _ASSET_VERSION

EMAIL_PATTERN=re.compile(r'^[^@\s]+@[^@\s]+\.[^@\s]{2,}$')

def connect():return store.db()
def init():
    store.DB=DB;store.init()
def password_hash(password,salt):
    return hashlib.pbkdf2_hmac('sha256',password.encode(),bytes.fromhex(salt),600000).hex()

def validate_account(body,c):
    discovered=c.execute('SELECT * FROM discovered WHERE id=?',(body.get('id'),)).fetchone()
    if not discovered:raise ValueError('Authorize cTrader first, then select a discovered account.')
    name=str(body.get('name','')).strip();provider=body.get('provider');kind=body.get('kind');role=body.get('role')
    if not name or len(name)>60:raise ValueError('Account name must contain 1 to 60 characters.')
    if provider not in ('FTMO','Pepperstone') or kind not in ('real','simulated') or role not in ('overlord','master','slave'):raise ValueError('Invalid account settings.')
    if provider=='FTMO' and kind!='simulated':raise ValueError('FTMO capital is classified as simulated capital.')
    if role=='overlord' and c.execute("SELECT 1 FROM accounts WHERE role='overlord'").fetchone():raise ValueError('An Overlord source is already configured.')
    if role=='master' and c.execute("SELECT 1 FROM accounts WHERE role='master'").fetchone():raise ValueError('A master is already configured.')
    raw=body.get('instruments')
    if raw is None:
        lots=float(body.get('lots',.1))
        if not math.isfinite(lots) or not .01<=lots<=100:raise ValueError('Lots must be between 0.01 and 100.')
        symbol=str(body.get('symbol','XAUUSD')).strip()
        if not symbol or len(symbol)>40:raise ValueError('Invalid symbol name.')
        rows=[{'instrument':'XAUUSD','symbol':symbol,'lots':lots}]
    else:
        if not isinstance(raw,list) or not 1<=len(raw)<=len(instruments.CATALOG):raise ValueError('Configure at least one supported instrument.')
        rows=[];seen=set()
        for item in raw:
            if not isinstance(item,dict):raise ValueError('Invalid instrument settings.')
            key=str(item.get('instrument','')).strip().upper()
            if key not in instruments.CATALOG or key in seen:raise ValueError('Unknown or duplicate instrument.')
            seen.add(key)
            symbol=str(item.get('symbol','')).strip()
            if not symbol or len(symbol)>40:raise ValueError('Invalid symbol name.')
            lots=float(item.get('lots',.1))
            if not math.isfinite(lots) or not .01<=lots<=100:raise ValueError('Lots must be between 0.01 and 100.')
            rows.append({'instrument':key,'symbol':symbol,'lots':lots})
    primary=next((x for x in rows if x['instrument']=='XAUUSD'),rows[0])
    return discovered,name,provider,kind,role,primary['lots'],primary['symbol'],rows

class Handler(SimpleHTTPRequestHandler):
    def __init__(self,*args,**kwargs):
        super().__init__(*args,directory=str(Path(__file__).parent/'public'),**kwargs)
    def log_message(self,fmt,*args):
        # Callback query contains a short-lived authorization code. Never log it.
        print('%s %s %s'%(self.address_string(),self.command,urlparse(self.path).path))
    def end_headers(self):
        # Static files are served with a modification time but no cache policy,
        # and browsers then invent one. That is how a deploy kept showing the
        # previous UI: HTML is never cached, and CSS/JS must revalidate.
        path=urlparse(self.path).path
        if path.endswith(('.css','.js')):
            self.send_header('Cache-Control','no-cache, must-revalidate')
        elif not path.startswith('/api/') and not path.endswith(('.mp4','.jpg','.png','.svg','.ico')):
            self.send_header('Cache-Control','no-store')
        self.send_header('X-Content-Type-Options','nosniff');self.send_header('X-Frame-Options','DENY')
        self.send_header('Referrer-Policy','no-referrer')
        self.send_header('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'")
        if SECURE:self.send_header('Strict-Transport-Security','max-age=31536000')
        super().end_headers()
    def output(self,data,status=200,cookie=None):
        raw=json.dumps(data,allow_nan=False).encode();self.send_response(status)
        self.send_header('Content-Type','application/json');self.send_header('Cache-Control','no-store')
        self.send_header('Content-Length',str(len(raw)))
        if cookie or getattr(self,'renewed_session_cookie',None):self.send_header('Set-Cookie',cookie or self.renewed_session_cookie)
        self.end_headers();self.wfile.write(raw)
    def session(self):
        cookie=SimpleCookie()
        try:cookie.load(self.headers.get('Cookie',''))
        except Exception:return None
        token=cookie.get('session');token=token.value if token else ''
        session=store.one('SELECT sessions.*,users.username,users.email FROM sessions JOIN users ON users.id=sessions.user_id WHERE token=? AND expires>?',(hashlib.sha256(token.encode()).hexdigest(),time.time()))
        if session and session['expires']<time.time()+SESSION_TTL*2/3:
            expires=time.time()+SESSION_TTL
            with store.db() as c:c.execute('UPDATE sessions SET expires=? WHERE token=?',(expires,session['token']))
            self.renewed_session_cookie='session='+token+'; HttpOnly; SameSite=Strict; Path=/; Max-Age='+str(SESSION_TTL)+('; Secure' if SECURE else '')
        return session
    def document(self,name):
        """Send an HTML document with versioned asset URLs and no caching."""
        try:raw=(PUBLIC/name).read_text('utf-8')
        except OSError:
            self.send_error(404);return
        version=asset_version()
        for asset in ('style.css','app.js','landing.js','auth.css'):
            raw=raw.replace('"/%s"'%asset,'"/%s?v=%s"'%(asset,version))
        body=raw.encode()
        self.send_response(200)
        self.send_header('Content-Type','text/html; charset=utf-8')
        self.send_header('Cache-Control','no-store')
        self.send_header('Content-Length',str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path=urlparse(self.path).path
        if path=='/health':
            heartbeat=store.one("SELECT value FROM engine_status WHERE key='heartbeat'")
            return self.output({'ok':True,'engineRunning':bool(heartbeat and time.time()-json.loads(heartbeat['value'])<20)})
        if path=='/api/session':
            session=self.session();setup=not store.one('SELECT 1 FROM users')
            return self.output({'authenticated':bool(session),'setupRequired':setup,'username':session['username'] if session else None,'csrf':session['csrf'] if session else None})
        if path.startswith('/api/'):
            if not self.session():return self.output({'error':'Please sign in.'},401)
            if path=='/api/state':return self.output(store.public_state())
            return self.output({'error':'Not found.'},404)
        if path=='/':
            # Anonymous visitors see the shared landing page; the application
            # itself lives at /app so the landing can stay a plain marketing
            # screen with no session data on it. A signed-in visitor is sent to
            # /app rather than served the app at '/', so the address bar always
            # says which of the two screens is on display.
            if self.session():
                self.send_response(302);self.send_header('Location','/app')
                self.send_header('Cache-Control','no-store');self.end_headers()
                return
            return self.document('landing.html')
        if path=='/login':
            # Alias so the three products share one sign-in URL shape. The app
            # reads ?mode= from the address bar, so the query is kept as-is.
            return self.document('index.html')
        if path in ('/app','/ctrader/callback'):
            return self.document('index.html')
        return super().do_GET()
    def same_origin(self):
        """True when the request comes from this app's own origin.

        Exact match against APP_ORIGIN is the rule. A loopback server is reached
        as both 127.0.0.1 and localhost, and the browser sends whichever
        spelling it was opened with, so the sibling loopback name on the same
        scheme and port is accepted too. A real domain stays exact-match only.
        """
        origin=self.headers.get('Origin','')
        if origin==ORIGIN:return True
        configured=urlparse(ORIGIN);candidate=urlparse(origin)
        loopback={'localhost','127.0.0.1','::1'}
        if configured.hostname not in loopback or candidate.hostname not in loopback:return False
        return candidate.scheme==configured.scheme and candidate.port==configured.port
    def do_POST(self):
        if not self.same_origin():return self.output({'error':'Origin not allowed.'},403)
        try:
            length=int(self.headers.get('Content-Length','0'))
            if not 0<length<=16384:return self.output({'error':'Invalid request size.'},413)
            body=json.loads(self.rfile.read(length),parse_constant=lambda _: (_ for _ in ()).throw(ValueError()))
            if not isinstance(body,dict):raise ValueError()
        except (ValueError,UnicodeDecodeError):return self.output({'error':'Invalid request.'},400)
        path=urlparse(self.path).path
        try:
            if path in ('/api/setup','/api/login','/api/register','/api/reset'):return self.login(path,body)
            session=self.session()
            if not session:return self.output({'error':'Please sign in.'},401)
            if not hmac.compare_digest(self.headers.get('X-CSRF-Token',''),session['csrf']):return self.output({'error':'Invalid session.'},403)
            if path=='/api/ctrader/connect':return self.output(oauth.begin(session['token'],ORIGIN))
            if path=='/api/ctrader/exchange':return self.output(oauth.exchange(body.get('code'),body.get('state'),session['token'],ORIGIN))
            if path=='/api/emergency':
                from copier.safety import trip
                trip('Manual emergency stop: all slave positions and pending orders')
                return self.output({'ok':True,'status':'queued'})
            with store.db() as c:
                if path=='/api/logout':
                    c.execute('DELETE FROM sessions WHERE token=?',(session['token'],))
                    c.commit() # Invalidate before responding; a following request may use another thread.
                    return self.output({'ok':True},cookie='session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'+('; Secure' if SECURE else ''))
                if path=='/api/pause':
                    if not isinstance(body.get('paused'),bool):raise ValueError('Invalid pause setting.')
                    paused=body['paused']
                    if not paused:
                        state=store.public_state()
                        if state['safety']['latched']:raise ValueError('Review and reset the safety stop first.')
                        if c.execute("SELECT 1 FROM account_removals WHERE status='queued'").fetchone():raise ValueError('Wait for account removal to complete.')
                        if not state['brokerConnected']:raise ValueError('Connections, protection monitor or broker confirmations are not healthy.')
                        if state['engine']['stale']:raise ValueError('Copy engine is unreachable.')
                        if not state['engine'].get('trading_enabled'):raise ValueError('Trade execution is disabled in the server configuration.')
                        if not any(a['role']=='master' and a['status']=='connected' for a in state['accounts']):raise ValueError('A synchronized master is required.')
                        if any(a['role']=='overlord' for a in state['accounts']) and not any(a['role']=='master' and a['enabled'] and a['status']=='connected' for a in state['accounts']):raise ValueError('Enable and synchronize the master relay before starting the copy chain.')
                        if any(a['role']=='overlord' for a in state['accounts']) and not any(a['role']=='overlord' and a['status']=='connected' for a in state['accounts']):raise ValueError('The Overlord source must be synchronized before starting the copy chain.')
                        if not any(a['role']=='slave' and a['enabled'] and a['status']=='connected' for a in state['accounts']):raise ValueError('At least one enabled, synchronized slave is required.')
                    c.execute("UPDATE settings SET value=? WHERE key='paused'",('true' if paused else 'false',))
                    event='New copies '+('paused; existing positions remain managed.' if paused else 'enabled.')
                elif path=='/api/safety/reset':
                    c.execute('BEGIN IMMEDIATE')
                    state=store.public_state()
                    if state['engine']['stale'] or any(not x['ok'] for x in state['health'] if x['label']!='No safety stop'):raise ValueError('All connections and broker confirmations must be healthy.')
                    if any(x['status']!='flat' or time.time()-(x['verified'] or 0)>5 for x in state['safety']['liquidations']):raise ValueError('All affected slaves need a fresh broker confirmation of no positions or pending orders.')
                    c.execute('DELETE FROM liquidations')
                    c.execute("INSERT OR REPLACE INTO settings VALUES('safety_latched','false')")
                    event='Safety stop reset; new copies remain paused.'
                elif path=='/api/safety/policy':
                    from copier.safety import DEFAULTS
                    limits={'max_entries':(1,20),'entry_window':(1,60),'max_positions':(1,50),'max_signal_age':(1,30),'protection_timeout':(1,15),'unprotected_timeout':(1,300),'disconnect_timeout':(1,30)}
                    values={}
                    for key,default in DEFAULTS.items():
                        value=body.get(key,default)
                        if key=='copy_without_stop_loss':
                            if not isinstance(value,bool):raise ValueError('Invalid protection rule: '+key)
                        elif isinstance(value,bool) or not isinstance(value,int) or not limits[key][0]<=value<=limits[key][1]:raise ValueError('Invalid protection rule: '+key)
                        values[key]=value
                    c.execute("INSERT OR REPLACE INTO settings VALUES('safety_policy',?)",(json.dumps(values),))
                    event='Protection rules updated.'
                elif path=='/api/accounts':
                    c.execute('BEGIN IMMEDIATE')
                    d,name,provider,kind,role,lots,symbol,instrument_rows=validate_account(body,c)
                    c.execute('''INSERT INTO accounts(id,broker_id,environment,token_id,name,provider,kind,role,lots,enabled,symbol_name)
                        VALUES(?,?,?,?,?,?,?,?,?,0,?)''',(d['id'],d['broker_id'],d['environment'],d['token_id'],name,provider,kind,role,lots,symbol))
                    for item in instrument_rows:
                        c.execute('INSERT INTO account_instruments(account_id,instrument,symbol_name,lots,enabled) VALUES(?,?,?,?,1)',(d['id'],item['instrument'],item['symbol'],item['lots']))
                    event='cTrader account added: '+name+' · '+role
                elif path=='/api/rules':
                    account=c.execute('SELECT * FROM accounts WHERE id=?',(body.get('id'),)).fetchone()
                    if not account or account['role'] not in ('master','slave'):raise ValueError('Copy target account not found.')
                    if account['role']=='master' and not c.execute("SELECT 1 FROM accounts WHERE role='overlord'").fetchone():raise ValueError('A master copy rule is only available when an Overlord source is configured.')
                    enabled=body.get('enabled')
                    if not isinstance(enabled,bool):raise ValueError('Invalid lots or activation setting.')
                    if enabled and c.execute("SELECT 1 FROM account_removals WHERE account_id=? AND status='queued'",(account['id'],)).fetchone():raise ValueError('Account removal is pending.')
                    if enabled and account['status']!='connected':raise ValueError('The copy target must synchronize successfully first.')
                    raw=body.get('instruments')
                    if raw is None:
                        lots=float(body.get('lots'))
                        if not math.isfinite(lots) or not .01<=lots<=100:raise ValueError('Invalid lots or activation setting.')
                        items=[{'instrument':'XAUUSD','lots':lots,'enabled':True}]
                    else:
                        if not isinstance(raw,list) or not raw:raise ValueError('Configure at least one instrument rule.')
                        items=[]
                        for item in raw:
                            if not isinstance(item,dict):raise ValueError('Invalid instrument rule.')
                            key=str(item.get('instrument','')).strip().upper();lots=float(item.get('lots'));flag=item.get('enabled')
                            if key not in instruments.CATALOG or not isinstance(flag,bool) or not math.isfinite(lots) or not .01<=lots<=100:raise ValueError('Invalid instrument rule.')
                            if flag and c.execute("SELECT 1 FROM account_removals WHERE account_id=? AND status='queued'",(account['id'],)).fetchone():raise ValueError('Account removal is pending.')
                            items.append({'instrument':key,'lots':lots,'enabled':flag})
                        if len({x['instrument'] for x in items})!=len(items):raise ValueError('Duplicate instrument rule.')
                    from copier.engine import lots_to_volume
                    for item in items:
                        row=c.execute('SELECT * FROM account_instruments WHERE account_id=? AND instrument=?',(account['id'],item['instrument'])).fetchone()
                        if not row:raise ValueError(item['instrument']+' is not configured on this account. Add its broker symbol in account settings first.')
                        if row['symbol_json']:lots_to_volume(item['lots'],json.loads(row['symbol_json']))
                        c.execute('UPDATE account_instruments SET lots=?,enabled=? WHERE account_id=? AND instrument=?',(item['lots'],int(item['enabled']),account['id'],item['instrument']))
                    primary=c.execute("SELECT * FROM account_instruments WHERE account_id=? ORDER BY CASE instrument WHEN 'XAUUSD' THEN 0 ELSE 1 END, instrument LIMIT 1",(account['id'],)).fetchone()
                    if primary:c.execute('UPDATE accounts SET lots=?,enabled=?,symbol_name=?,symbol_id=?,symbol_json=? WHERE id=?',(primary['lots'],int(enabled),primary['symbol_name'],primary['symbol_id'],primary['symbol_json'],account['id']))
                    event='Copy rule saved: '+account['name']+' · '+', '.join(item['instrument']+' '+str(item['lots'])+' Lots '+('enabled' if item['enabled'] else 'paused') for item in items)+' · '+('enabled' if enabled else 'paused')
                elif path=='/api/risk':
                    from copier.risk import day_key
                    account=c.execute("SELECT * FROM accounts WHERE id=? AND role='slave'",(body.get('id'),)).fetchone()
                    if not account:raise ValueError('Slave not found.')
                    def amount(key,optional=False):
                        value=body.get(key)
                        if optional and value in (None,''):return None
                        value=float(value)
                        if not math.isfinite(value) or value<=0:raise ValueError('Amounts must be positive: '+key)
                        return value
                    initial=amount('initial_balance');maximum=amount('max_loss',True);daily=amount('daily_loss',True)
                    warning=float(body.get('warning_pct',20))
                    if not math.isfinite(warning) or not 1<=warning<=100:raise ValueError('Warning threshold must be between 1 and 100 percent.')
                    if maximum is not None and maximum>initial:raise ValueError('Max Loss cannot exceed the initial balance.')
                    c.execute('INSERT OR REPLACE INTO risk_limits VALUES(?,?,?,?,?)',(account['id'],initial,maximum,daily,warning))
                    if body.get('day_balance') not in (None,''):
                        c.execute("INSERT OR REPLACE INTO risk_days VALUES(?,?,?,'manual')",(account['id'],day_key(),amount('day_balance')))
                    event='Loss display saved: '+account['name']+' · warnings only, no trading restriction'
                elif path=='/api/goals':
                    account=c.execute("SELECT * FROM accounts WHERE id=? AND role='slave'",(body.get('id'),)).fetchone()
                    if not account:raise ValueError('Slave not found.')
                    raw=body.get('goals')
                    if not isinstance(raw,list) or len(raw)>6:raise ValueError('Provide up to six profit goals.')
                    cleaned=[]
                    for item in raw:
                        if not isinstance(item,dict):raise ValueError('Invalid profit goal.')
                        label=str(item.get('label','')).strip()
                        if not label or len(label)>40:raise ValueError('Profit goal label must contain 1 to 40 characters.')
                        target=float(item.get('target'))
                        if not math.isfinite(target) or not 0.01<=target<=100000000:raise ValueError('Profit target must be a positive amount.')
                        reference=item.get('reference')
                        if reference in (None,''):reference=None
                        else:
                            reference=float(reference)
                            if not math.isfinite(reference) or reference<=0:raise ValueError('Starting balance must be a positive amount.')
                        cleaned.append(dict(label=label,target=target,reference=reference))
                    c.execute('DELETE FROM profit_goals WHERE account_id=?',(account['id'],))
                    for position,item in enumerate(cleaned):
                        c.execute('INSERT INTO profit_goals(account_id,position,label,target,reference,created) VALUES(?,?,?,?,?,?)',(account['id'],position,item['label'],item['target'],item['reference'],time.time()))
                    event=('Profit goals saved: '+account['name']+' · '+', '.join(x['label']+' +'+str(x['target']) for x in cleaned)) if cleaned else 'Profit goals cleared: '+account['name']
                elif path=='/api/mapping/resync':
                    mapping=c.execute("SELECT * FROM mappings WHERE id=? AND status='active'",(body.get('id'),)).fetchone()
                    if not mapping:raise ValueError('Active copy not found.')
                    c.execute('UPDATE mappings SET sl_override=0,tp_override=0,protection_initialized=0 WHERE id=?',(mapping['id'],))
                    event='Master SL/TP restored: '+mapping['id']
                elif path=='/api/account/remove':
                    c.execute('BEGIN IMMEDIATE')
                    account=c.execute('SELECT * FROM accounts WHERE id=?',(body.get('id'),)).fetchone()
                    if not account:raise ValueError('Account not found.')
                    state=store.public_state()
                    if state['engine']['stale']:raise ValueError('Start the copy engine so it can verify the broker account before removal.')
                    c.execute("UPDATE settings SET value='true' WHERE key='paused'")
                    c.execute('UPDATE accounts SET enabled=0 WHERE id=?',(account['id'],))
                    c.execute("INSERT INTO account_removals VALUES(?,'queued',NULL,?) ON CONFLICT(account_id) DO UPDATE SET status='queued',error=NULL,created=excluded.created",(account['id'],time.time()))
                    event='Account removal requested: '+account['name']+'; new copies paused pending broker verification.'
                elif path=='/api/account/update':
                    account=c.execute('SELECT * FROM accounts WHERE id=?',(body.get('id'),)).fetchone()
                    if not account:raise ValueError('Account not found.')
                    name=str(body.get('name',account['name'])).strip()
                    if not name or len(name)>60:raise ValueError('Invalid account name.')
                    updates={}
                    if 'instruments' in body:
                        raw=body.get('instruments')
                        if not isinstance(raw,list):raise ValueError('Invalid instrument settings.')
                        for item in raw:
                            if not isinstance(item,dict):raise ValueError('Invalid instrument settings.')
                            key=str(item.get('instrument','')).strip().upper()
                            if key not in instruments.CATALOG:raise ValueError('Unknown instrument.')
                            symbol=str(item.get('symbol','')).strip()
                            if len(symbol)>40:raise ValueError('Invalid symbol name.')
                            updates[key]=symbol
                    elif 'symbol' in body:
                        symbol=str(body.get('symbol',account['symbol_name'])).strip()
                        if not symbol or len(symbol)>40:raise ValueError('Invalid symbol name.')
                        updates['XAUUSD']=symbol
                    changed=False
                    for key,symbol in updates.items():
                        row=c.execute('SELECT * FROM account_instruments WHERE account_id=? AND instrument=?',(account['id'],key)).fetchone()
                        if not symbol:
                            if c.execute("SELECT COUNT(*) n FROM account_instruments WHERE account_id=?",(account['id'],)).fetchone()['n']<=1:raise ValueError('At least one instrument must remain configured.')
                            if c.execute("SELECT 1 FROM mappings WHERE (master_account=? OR slave_account=?) AND instrument=? AND status NOT IN ('closed','failed')",(account['id'],account['id'],key)).fetchone():raise ValueError('The '+key+' symbol cannot be changed while active position mappings exist.')
                            if row:c.execute('DELETE FROM account_instruments WHERE account_id=? AND instrument=?',(account['id'],key));changed=True
                            continue
                        if row:
                            if row['symbol_name']!=symbol:
                                if c.execute("SELECT 1 FROM mappings WHERE (master_account=? OR slave_account=?) AND instrument=? AND status NOT IN ('closed','failed')",(account['id'],account['id'],key)).fetchone():raise ValueError('The '+key+' symbol cannot be changed while active position mappings exist.')
                                c.execute('UPDATE account_instruments SET symbol_name=?,symbol_id=NULL,symbol_json=NULL WHERE account_id=? AND instrument=?',(symbol,account['id'],key));changed=True
                        else:
                            c.execute('INSERT INTO account_instruments(account_id,instrument,symbol_name,lots,enabled) VALUES(?,?,?,?,1)',(account['id'],key,symbol,account['lots'] or .1));changed=True
                    c.execute('UPDATE accounts SET name=? WHERE id=?',(name,account['id']))
                    if changed:
                        # A short synchronization pass resolves the changed broker symbols.
                        # Other instruments remain configured and copying is not disabled.
                        c.execute("UPDATE accounts SET status='pending' WHERE id=?",(account['id'],))
                        primary=c.execute("SELECT * FROM account_instruments WHERE account_id=? ORDER BY CASE instrument WHEN 'XAUUSD' THEN 0 ELSE 1 END, instrument LIMIT 1",(account['id'],)).fetchone()
                        if primary:c.execute('UPDATE accounts SET lots=?,symbol_name=?,symbol_id=?,symbol_json=? WHERE id=?',(primary['lots'],primary['symbol_name'],primary['symbol_id'],primary['symbol_json'],account['id']))
                    event='Account settings updated: '+name
                elif path=='/api/password':
                    user=c.execute('SELECT * FROM users WHERE id=?',(session['user_id'],)).fetchone()
                    old=str(body.get('current',''));new=str(body.get('password',''))
                    if not hmac.compare_digest(password_hash(old,user['salt']),user['hash']):raise ValueError('Current password is incorrect.')
                    if not 12<=len(new)<=512:raise ValueError('New password must contain 12 to 512 characters.')
                    salt=secrets.token_hex(16);c.execute('UPDATE users SET salt=?,hash=? WHERE id=?',(salt,password_hash(new,salt),user['id']))
                    c.execute('DELETE FROM sessions WHERE user_id=? AND token!=?',(user['id'],session['token']))
                    event='Administrator password changed; other sessions ended.'
                else:return self.output({'error':'Not found.'},404)
                c.execute('INSERT INTO audit(event) VALUES(?)',(event,))
            self.output({'ok':True})
        except (ValueError,TypeError):
            import sys
            error=sys.exc_info()[1]
            return self.output({'error':str(error) or 'Invalid input.'},400)
        except __import__('sqlite3').IntegrityError:return self.output({'error':'Account or user already exists.'},409)
    def login(self,path,body):
        now=time.time();ip=self.client_address[0]
        with ATTEMPT_LOCK:
            attempts=ATTEMPTS.setdefault(ip,[]);attempts[:]=[x for x in attempts if x>now-300]
            if len(attempts)>=10:return self.output({'error':'Too many attempts. Try again in five minutes.'},429)
            attempts.append(now)
        # The login identifier is a username, matching the trading dashboard.
        # `email` is still accepted so existing bookmarks and scripts keep working.
        raw=str(body.get('username') or body.get('email') or '').strip()
        password=str(body.get('password',''))
        if not raw or len(raw)>254 or len(password)>512:raise ValueError('Credentials are too long.')
        with store.db() as c:
            if path in ('/api/setup','/api/register','/api/reset'):
                # Creating or resetting an account is gated by SETUP_TOKEN, a
                # server-side secret. Without it anyone who reached the page could
                # register into a private trading workspace.
                secret=os.environ.get('SETUP_TOKEN','')
                supplied=str(body.get('setupToken',''))
                if not secret or not hmac.compare_digest(supplied,secret):return self.output({'error':'Invalid setup token.'},403)
                if len(password)<12:raise ValueError('Use a password of at least 12 characters.')
                if len(raw)<2:raise ValueError('Use a username of at least 2 characters.')
                # Registration carries the account's contact address; reset does
                # not, because the sign-in name may be either one.
                email=str(body.get('email','')).strip()
                if path=='/api/reset':
                    email=None
                elif not email and path=='/api/setup':
                    email=raw  # the legacy alias may carry no separate address
                if email is not None and (len(email)>254 or not EMAIL_PATTERN.match(email)):
                    raise ValueError('Enter a valid email address.')
                salt=secrets.token_hex(16);digest=password_hash(password,salt)
                c.execute('BEGIN IMMEDIATE')
                # Case-insensitive lookups so "Tristan Gimm" and "tristan gimm"
                # are one account, while the display keeps the typed spelling.
                if path=='/api/reset':
                    # The address identifies the account too, so a forgotten
                    # username is recoverable.
                    existing=c.execute('SELECT id FROM users WHERE username=? COLLATE NOCASE OR email=? COLLATE NOCASE',(raw,raw)).fetchone()
                    if not existing:return self.output({'error':'No account with that username or email.'},404)
                    c.execute('UPDATE users SET salt=?,hash=? WHERE id=?',(salt,digest,existing['id']))
                elif c.execute('SELECT 1 FROM users WHERE username=? COLLATE NOCASE',(raw,)).fetchone():
                    return self.output({'error':'That username is already taken.'},409)
                elif c.execute('SELECT 1 FROM users WHERE email=? COLLATE NOCASE',(email,)).fetchone():
                    return self.output({'error':'That email address is already registered.'},409)
                else:
                    c.execute('INSERT INTO users(username,email,salt,hash) VALUES(?,?,?,?)',(raw,email,salt,digest))
            user=c.execute('SELECT * FROM users WHERE username=? COLLATE NOCASE OR email=? COLLATE NOCASE',(raw,raw)).fetchone()
            salt=user['salt'] if user else '0'*32
            valid=hmac.compare_digest(password_hash(password,salt),user['hash'] if user else '0'*64)
            if not user or not valid:return self.output({'error':'Invalid credentials.'},401)
            token=secrets.token_urlsafe(32);csrf=secrets.token_urlsafe(32)
            c.execute('DELETE FROM sessions WHERE expires<?',(now,))
            c.execute('INSERT INTO sessions VALUES(?,?,?,?)',(hashlib.sha256(token.encode()).hexdigest(),user['id'],now+SESSION_TTL,csrf))
        return self.output({'ok':True,'csrf':csrf},cookie='session='+token+'; HttpOnly; SameSite=Strict; Path=/; Max-Age='+str(SESSION_TTL)+('; Secure' if SECURE else ''))

if __name__=='__main__':
    init();ThreadingHTTPServer(('0.0.0.0',int(os.environ.get('PORT','8080'))),Handler).serve_forever()
