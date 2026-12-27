"""Pending entry mirroring, sharing durable position mappings and command intents."""
import json
import secrets
import time
from . import store, safety, instruments
from .transport import M, BrokerError, protection_price
from .protocol import OpenApiModelMessages_pb2 as Model

FIELDS=('limitPrice','stopPrice','stopLoss','takeProfit','relativeStopLoss','relativeTakeProfit','expirationTimestamp','slippageInPoints','stopTriggerMethod')
PRICES=('stopLoss','takeProfit','relativeStopLoss','relativeTakeProfit')

def price(message,field):
    """Present protection values only; an absent or explicit zero price is no protection."""
    return protection_price(message,field) if field in ('stopLoss','takeProfit') else getattr(message,field) if message.HasField(field) else None

def value(source,field):
    """Same normalization for a stored command payload or a broker message."""
    if isinstance(source,dict):raw=source.get(field)
    else:return price(source,field)
    return raw if raw else None

def master_event(engine,account,order,position=None,allow_new=False):
    if order.orderType not in (2,3,6) or order.closingOrder:return
    rule=store.instrument_for_symbol(account['id'],order.tradeData.symbolId)
    if not rule:return
    instrument=rule['instrument']
    aid=account['id'];oid=order.orderId;stamp=order.utcLastUpdateTimestamp or order.tradeData.openTimestamp
    old=store.one('SELECT * FROM master_orders WHERE account_id=? AND order_id=?',(aid,oid))
    if old and stamp<old['updated']:return
    store.execute('INSERT OR REPLACE INTO master_orders VALUES(?,?,?,?,?)',(aid,oid,order.SerializeToString(),order.orderStatus,stamp))
    linked=store.rows('SELECT * FROM mappings WHERE master_account=? AND master_order=?',(aid,oid))
    if order.HasField('positionId') and (order.executedVolume or order.orderStatus==2):
        # Move the existing reservation to the real master position BEFORE update_master.
        store.execute('UPDATE mappings SET master_position=? WHERE master_account=? AND master_order=?',(order.positionId,aid,oid))
        if position is not None and linked:engine.update_master(account,position,allow_new=False)
        for m in linked:engine.schedule(m['id'])
        return
    if order.orderStatus!=1:
        store.execute('UPDATE master_positions SET closed=1,volume=0 WHERE account_id=? AND position_id=?',(aid,-oid))
        for m in linked:engine.schedule(m['id'])
        return
    price=order.limitPrice if order.orderType==2 else order.stopPrice
    side=order.tradeData.tradeSide;sign=1 if side==1 else -1
    sl=protection_price(order,'stopLoss') or (price-sign*order.relativeStopLoss/100000 if order.HasField('relativeStopLoss') and order.relativeStopLoss else None)
    tp=protection_price(order,'takeProfit') or (price+sign*order.relativeTakeProfit/100000 if order.HasField('relativeTakeProfit') and order.relativeTakeProfit else None)
    copy_unprotected=safety.policy()['copy_without_stop_loss']
    store.execute('''INSERT INTO master_positions(account_id,position_id,initial_volume,volume,side,sl,tp,price,updated,closed,eligible,instrument) VALUES(?,?,?,?,?,?,?,?,?,0,?,?)
        ON CONFLICT(account_id,position_id) DO UPDATE SET volume=excluded.volume,sl=excluded.sl,tp=excluded.tp,price=excluded.price,updated=excluded.updated,instrument=excluded.instrument''',
        (aid,-oid,order.tradeData.volume,order.tradeData.volume,side,sl,tp,price,stamp,int(sl is not None or copy_unprotected),instrument))
    fresh=allow_new and not old and store.setting('paused')=='false' and engine.trading_enabled() and time.time()*1000-stamp<=safety.policy()['max_signal_age']*1000
    # A pending order without a stop loss is copied only when enabled; a take profit stays optional.
    if fresh and sl is None and not copy_unprotected:
        fresh=False;store.audit('Copy skipped: master order #'+str(oid)+' has no stop loss.')
    if fresh:
        from .engine import lots_to_volume
        for slave in store.copy_targets(account['role']):
            if slave['id'] not in engine.ready:continue
            target=store.instrument_rule(slave['id'],instrument)
            if not target or not target['enabled'] or not target['symbol_json'] or target['symbol_id'] is None:
                store.audit('Copy skipped: '+slave['name']+' has no enabled '+instruments.display(instrument)+' copy rule.');continue
            try:volume=lots_to_volume(target['lots'],json.loads(target['symbol_json']))
            except ValueError as exc:store.audit(slave['name']+': '+str(exc));continue
            mid=secrets.token_hex(12)
            store.execute('''INSERT OR IGNORE INTO mappings(id,master_account,master_position,master_order,slave_account,initial_master,initial_slave,label,status,created,instrument)
                VALUES(?,?,?,?,?,?,?,?,?,?,?)''',(mid,aid,-oid,oid,slave['id'],order.tradeData.volume,volume,'gimm:'+mid,'pending',time.time(),instrument))
    for m in store.rows("SELECT id FROM mappings WHERE master_account=? AND master_order=? AND status NOT IN ('closed','failed')",(aid,oid)):engine.schedule(m['id'])

def slave_event(engine,account,order,position=None):
    if order.orderType not in (2,3,6) or order.closingOrder:return
    m=store.one('SELECT * FROM mappings WHERE slave_account=? AND label=? AND master_order IS NOT NULL',(account['id'],order.tradeData.label))
    if not m:return
    store.execute('UPDATE mappings SET slave_order=? WHERE id=?',(order.orderId,m['id']))
    if position is not None and position.positionStatus in (1,2):
        engine.save_position(account,position)
        store.execute("UPDATE mappings SET slave_position=?,status='active',error=NULL WHERE id=?",(position.positionId,m['id']))
    elif order.orderStatus in (3,4,5) and not order.executedVolume and not m['slave_position']:
        store.execute("UPDATE mappings SET status='closed',error=NULL WHERE id=?",(m['id'],))
    elif order.orderStatus==1 and (m['status']=='opening' or store.one("SELECT 1 FROM commands WHERE mapping_id=? AND kind='open' AND status IN ('sending','uncertain')",(m['id'],))):
        store.execute("UPDATE mappings SET status='active',error=NULL WHERE id=? AND status IN ('opening','uncertain')",(m['id'],))
    store.execute("UPDATE commands SET status='reconciled',error=NULL WHERE mapping_id=? AND kind='open' AND status IN ('sending','uncertain')",(m['id'],))
    for cmd in store.rows("SELECT * FROM commands WHERE mapping_id=? AND kind='pending_amend' AND status='uncertain'",(m['id'],)):
        payload=json.loads(cmd['payload'])
        same=all(value(order,k)==value(payload,k) for k in PRICES)
        same=same and all(value(order,k)==value(payload,k) for k in FIELDS if k in payload and k not in PRICES)
        if same:
            store.execute("UPDATE commands SET status='reconciled',error=NULL WHERE id=?",(cmd['id'],))
            store.execute("UPDATE mappings SET status='active',error=NULL WHERE id=?",(m['id'],))
    engine.schedule(m['id'])

async def sync(engine,mapping,source,slave):
    """Return True while this copy is an unfilled pending order."""
    if not mapping['master_order']:return False
    mid=mapping['id'];saved=store.one('SELECT * FROM master_orders WHERE account_id=? AND order_id=?',(mapping['master_account'],mapping['master_order']))
    if not saved:return True
    order=Model.ProtoOAOrder.FromString(saved['payload'])
    if mapping['slave_position']:
        # A partial fill can leave a live remainder. Cancel that before closing
        # the filled position, or when the master cancels its own remainder.
        if mapping['slave_order'] and (source['closed'] or order.orderStatus in (3,4,5)):
            if store.one("SELECT 1 FROM commands WHERE mapping_id=? AND kind='cancel' AND status IN ('sending','uncertain')",(mid,)):return False
            details=await engine.conn(slave).request(M.ProtoOAOrderDetailsReq(ctidTraderAccountId=slave['broker_id'],orderId=mapping['slave_order']))
            if details.order.orderStatus==1:
                response=await engine.command(mapping,'cancel',M.ProtoOACancelOrderReq(ctidTraderAccountId=slave['broker_id'],orderId=mapping['slave_order']))
                if response and response.HasField('order'):slave_event(engine,slave,response.order,response.position if response.HasField('position') else None)
        return False
    if mapping['slave_order']:
        if source['closed']:
            if store.one("SELECT 1 FROM commands WHERE mapping_id=? AND kind='cancel' AND status IN ('sending','uncertain')",(mid,)):return True
            response=await engine.command(mapping,'cancel',M.ProtoOACancelOrderReq(ctidTraderAccountId=slave['broker_id'],orderId=mapping['slave_order']))
            if response and response.HasField('order'):slave_event(engine,slave,response.order,response.position if response.HasField('position') else None)
            return True
        # Details establish current broker fields, including fills racing an amendment.
        details=await engine.conn(slave).request(M.ProtoOAOrderDetailsReq(ctidTraderAccountId=slave['broker_id'],orderId=mapping['slave_order']))
        actual=details.order
        if actual.orderStatus!=1:
            await engine.reconcile(slave)
            if actual.orderStatus in (3,4,5) and not actual.executedVolume:
                store.execute("UPDATE mappings SET status='closed',error=NULL WHERE id=?",(mid,))
            return True
        request=M.ProtoOAAmendOrderReq(ctidTraderAccountId=slave['broker_id'],orderId=mapping['slave_order'],trailingStopLoss=False)
        changed=False
        for field in FIELDS:
            desired=price(order,field)
            # A copied pending order never loses its stop loss; only add or move it.
            if field=='stopLoss' and desired is None and price(order,'relativeStopLoss') is None:
                desired=price(actual,'stopLoss')
            if desired is not None:
                setattr(request,field,desired)
                if price(actual,field)!=desired:changed=True
            elif price(actual,field) is not None:changed=True
        if changed:
            response=await engine.command(mapping,'pending_amend',request)
            if response is None:return True
            if response.HasField('position') and response.HasField('order'):
                slave_event(engine,slave,response.order,response.position)
                return True
            if response.HasField('order'):
                for field in PRICES:
                    if price(order,field)!=price(response.order,field):
                        raise BrokerError('Pending order protection not confirmed')
            else:
                store.execute("UPDATE mappings SET status='uncertain',error='Pending amendment confirmation missing' WHERE id=?",(mid,))
        return True
    if source['closed'] or mapping['master_position']>0 or store.setting('paused')!='false' or not slave['enabled']:
        store.execute("UPDATE mappings SET status='closed',error='Pending entry no longer eligible' WHERE id=?",(mid,));return True
    target=store.instrument_rule(slave['id'],mapping['instrument'])
    if not target or target['symbol_id'] is None:raise ValueError('Broker symbol metadata missing for '+instruments.display(mapping['instrument'])+' on '+slave['name']+'.')
    request=M.ProtoOANewOrderReq(ctidTraderAccountId=slave['broker_id'],symbolId=target['symbol_id'],orderType=order.orderType,tradeSide=order.tradeData.tradeSide,volume=mapping['initial_slave'],label=mapping['label'],clientOrderId=mid,timeInForce=order.timeInForce if order.HasField('timeInForce') else 2,trailingStopLoss=False)
    for field in FIELDS:
        desired=price(order,field)
        if desired is not None:setattr(request,field,desired)
    store.execute("UPDATE mappings SET status='opening' WHERE id=?",(mid,))
    try:response=await engine.command(mapping,'open',request)
    except BrokerError as exc:
        store.execute("UPDATE mappings SET status='failed',error=? WHERE id=?",(str(exc),mid));raise
    if not response.HasField('order'):
        store.execute("UPDATE mappings SET status='uncertain',error='Pending order confirmation missing' WHERE id=?",(mid,));return True
    slave_event(engine,slave,response.order,response.position if response.HasField('position') else None)
    if response.order.orderStatus==1 and not response.HasField('position'):
        for field in PRICES:
            if price(request,field) is not None and price(request,field)!=price(response.order,field):
                raise BrokerError('Pending order protection not confirmed')
    store.audit('Pending order copied: '+slave['name']+' · Master order #'+str(order.orderId))
    return True

async def reconcile(engine,account,snapshot,connection):
    if account['role'] in ('overlord','master'):
        live={o.orderId for o in snapshot.order}
        positions={p.positionId:p for p in snapshot.position}
        for order in snapshot.order:master_event(engine,account,order)
        for saved in store.rows('SELECT * FROM master_orders WHERE account_id=? AND status=1',(account['id'],)):
            if saved['order_id'] in live:continue
            details=await connection.request(M.ProtoOAOrderDetailsReq(ctidTraderAccountId=account['broker_id'],orderId=saved['order_id']))
            master_event(engine,account,details.order,positions.get(details.order.positionId))
            if details.order.orderStatus==2 and details.order.positionId not in positions:
                pid=details.order.positionId
                rule=store.instrument_for_symbol(account['id'],details.order.tradeData.symbolId)
                if rule:
                    store.execute('''INSERT INTO master_positions(account_id,position_id,initial_volume,volume,side,sl,tp,price,updated,closed,eligible,instrument) VALUES(?,?,?,?,?,?,?,?,?,1,0,?)
                        ON CONFLICT(account_id,position_id) DO UPDATE SET closed=1,volume=0''',
                        (account['id'],pid,details.order.tradeData.volume,0,details.order.tradeData.tradeSide,None,None,details.order.executionPrice,details.order.utcLastUpdateTimestamp,rule['instrument']))
                for m in store.rows('SELECT id FROM mappings WHERE master_account=? AND master_position=?',(account['id'],pid)):engine.schedule(m['id'])
    if account['role'] in ('master','slave'):
        for order in snapshot.order:slave_event(engine,account,order)
        live={o.orderId for o in snapshot.order}
        positions={p.positionId:p for p in snapshot.position}
        for m in store.rows("SELECT * FROM mappings WHERE slave_account=? AND master_order IS NOT NULL AND slave_order IS NOT NULL AND slave_position IS NULL AND status NOT IN ('closed','failed')",(account['id'],)):
            if m['slave_order'] in live:continue
            details=await connection.request(M.ProtoOAOrderDetailsReq(ctidTraderAccountId=account['broker_id'],orderId=m['slave_order']))
            slave_event(engine,account,details.order,positions.get(details.order.positionId))
            if details.order.orderStatus==2 and details.order.positionId not in positions:
                store.execute("UPDATE mappings SET status='closed',error=NULL WHERE id=?",(m['id'],))
            if details.order.orderStatus in (2,3,4,5):
                store.execute("UPDATE commands SET status='reconciled',error=NULL WHERE mapping_id=? AND kind IN ('pending_amend','cancel') AND status IN ('sending','uncertain')",(m['id'],))
