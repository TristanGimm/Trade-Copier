"""Display-only fixed loss budgets and profit goals. Never issues orders or pauses the copier."""
import time
from datetime import datetime
from zoneinfo import ZoneInfo
from . import store

def day_key(now=None):
    return datetime.fromtimestamp(time.time() if now is None else now,ZoneInfo('Europe/Berlin')).date().isoformat()

def record_day(account_id,balance,now=None):
    store.execute("INSERT OR IGNORE INTO risk_days VALUES(?,?,?,'first_snapshot')",(account_id,day_key(now),balance))

def budget_level(used_pct,remaining_pct,warning_pct,breached):
    """Colour band for the loss progress bar: purple, amber near half, red at the warning band."""
    if breached:return 'breached'
    if remaining_pct<=warning_pct:return 'danger'
    if used_pct>=50:return 'watch'
    return 'safe'

def goals(account,config):
    """Goal progress from each starting balance to its profit target.

    Without a manual starting balance the first goal starts at the configured
    initial balance and every next goal starts where the previous one ends.
    """
    rows=store.rows('SELECT * FROM profit_goals WHERE account_id=? ORDER BY position',(account['id'],))
    equity=account['equity']
    chained=config['initial_balance'] if config else None
    result=[]
    for row in rows:
        target=row['target']
        reference=row['reference'] if row['reference'] is not None else chained
        earned=equity-reference if equity is not None and reference is not None else None
        pct=max(0,min(100,earned/target*100)) if earned is not None and target>0 else 0
        result.append(dict(position=row['position'],label=row['label'],target=target,reference=reference,
                           reference_manual=row['reference'] is not None,earned=earned,
                           remaining=None if earned is None else max(0,target-earned),pct=pct,
                           achieved=bool(earned is not None and earned>=target)))
        chained=reference+target if reference is not None else None
    return result

def view(account,now=None):
    config=store.one('SELECT * FROM risk_limits WHERE account_id=?',(account['id'],))
    goal_list=goals(account,config)
    if not config and not goal_list:return None
    day=store.one('SELECT * FROM risk_days WHERE account_id=? AND day=?',(account['id'],day_key(now)))
    def budget(reference,limit):
        if reference is None or limit is None or account['equity'] is None:return None
        floor=reference-limit;remaining=account['equity']-floor;used=reference-account['equity']
        used_pct=max(0,min(100,used/limit*100)) if limit else 0
        remaining_pct=remaining/limit*100 if limit else 0
        warning_pct=config['warning_pct'] if config else 20
        breached=remaining<=0
        return dict(limit=limit,floor=floor,remaining=remaining,used=used,
                    warning=remaining<=limit*warning_pct/100,breached=breached,
                    used_pct=used_pct,remaining_pct=remaining_pct,
                    level=budget_level(used_pct,remaining_pct,warning_pct,breached))
    return dict(config=config,total=budget(config['initial_balance'],config['max_loss']) if config else None,
                daily=budget(day['balance'] if day else None,config['daily_loss']) if config else None,day=day,
                goals=goal_list,
                stale=not account['updated'] or time.time()-account['updated']>30)
