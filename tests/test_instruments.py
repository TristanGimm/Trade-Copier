"""Multi-instrument copying: broker-specific symbols and per-instrument lots."""
import json
import sqlite3
import tempfile
import time
import unittest

import test_engine as fixtures
from copier import store
from copier.transport import M

NAS_MASTER={'symbolId':'126','lotSize':'100','minVolume':'10','maxVolume':'10000','stepVolume':'10','digits':1,'pipPosition':1}
NAS_SLAVE={'symbolId':'335','lotSize':'100','minVolume':'1','maxVolume':'100000','stepVolume':'1','digits':2,'pipPosition':1}


def add_instrument(account_id,instrument,symbol_name,symbol_id,symbol,lots,enabled=1):
    store.execute('''INSERT OR REPLACE INTO account_instruments(account_id,instrument,symbol_name,symbol_id,symbol_json,lots,enabled)
        VALUES(?,?,?,?,?,?,?)''',(account_id,instrument,symbol_name,symbol_id,json.dumps(symbol),lots,enabled))


class InstrumentCopyTests(fixtures.EngineTests):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        add_instrument('master','NAS100','NAS100',126,NAS_MASTER,0.2)
        add_instrument('slave','NAS100','US100.cash',335,NAS_SLAVE,0.15)

    def nas_position(self,pid=301,volume=100,sl=24900.0,status=1,stamp=None):
        p=fixtures.Model.ProtoOAPosition(positionId=pid,tradeData=fixtures.Model.ProtoOATradeData(symbolId=126,volume=volume,tradeSide=1,openTimestamp=int(time.time()*1000)-60000),positionStatus=status,swap=0,price=25000.0,utcLastUpdateTimestamp=stamp or int(time.time()*1000))
        if sl is not None:p.stopLoss=sl
        return p

    async def test_gold_and_nas100_use_their_own_broker_symbols_and_lots(self):
        self.source(fixtures.position(pid=101,symbol=10,sl=2990));await self.settle()
        request=next(r for r in self.conn.requests if isinstance(r,M.ProtoOANewOrderReq))
        self.assertEqual((request.symbolId,request.volume),(10,2000))
        gold=store.one("SELECT * FROM mappings WHERE master_position=101")
        self.assertEqual(gold['instrument'],'XAUUSD')

        self.conn.requests.clear()
        self.conn.positions.clear()
        self.source(self.nas_position(pid=301));await self.settle()
        request=next(r for r in self.conn.requests if isinstance(r,M.ProtoOANewOrderReq))
        self.assertEqual(request.ctidTraderAccountId,2)
        self.assertEqual((request.symbolId,request.volume),(335,15))
        nas=store.one("SELECT * FROM mappings WHERE master_position=301")
        self.assertEqual((nas['instrument'],nas['slave_position']),( 'NAS100',201))
        master=store.one("SELECT * FROM master_positions WHERE position_id=301")
        self.assertEqual(master['instrument'],'NAS100')
        self.assertEqual(store.one('SELECT * FROM positions WHERE account_id=? AND position_id=?',('slave',201))['symbol_id'],335)

    async def test_disabled_instrument_rule_skips_only_that_instrument(self):
        add_instrument('slave','NAS100','US100.cash',335,NAS_SLAVE,0.15,enabled=0)
        self.source(self.nas_position(pid=301));await self.settle()
        self.assertFalse([r for r in self.conn.requests if isinstance(r,M.ProtoOANewOrderReq)])
        self.assertIsNone(store.one('SELECT * FROM mappings WHERE master_position=301'))
        self.source(fixtures.position(pid=101,symbol=10,sl=2990));await self.settle()
        orders=[r for r in self.conn.requests if isinstance(r,M.ProtoOANewOrderReq)]
        self.assertEqual(len(orders),1)
        self.assertEqual((orders[0].symbolId,orders[0].volume),(10,2000))

    async def test_nas100_close_follows_master_and_slave_symbol_metadata(self):
        self.source(self.nas_position(pid=301));await self.settle()
        request=next(r for r in self.conn.requests if isinstance(r,M.ProtoOANewOrderReq))
        self.assertEqual((request.symbolId,request.volume),(335,15))
        self.source(self.nas_position(pid=301,volume=0,sl=None,status=2,stamp=int(time.time()*1000)+2000));await self.settle()
        self.assertEqual(self.conn.positions[201].positionStatus,2)
        self.assertEqual(store.one('SELECT status FROM mappings WHERE master_position=301')['status'],'closed')

    async def test_legacy_account_without_instrument_row_gets_xauusd_rule(self):
        store.execute("DELETE FROM account_instruments WHERE account_id='slave'")
        store.init()
        row=store.instrument_rule('slave','XAUUSD')
        self.assertEqual((row['symbol_name'],row['symbol_id'],row['lots']),( 'XAUUSD',10,0.2))


class LegacyMigrationTests(unittest.TestCase):
    def test_old_schema_gains_instrument_columns_and_xauusd_rule(self):
        with tempfile.TemporaryDirectory() as directory:
            path=directory+'/old.db'
            connection=sqlite3.connect(path)
            connection.executescript('''
                CREATE TABLE accounts(id TEXT PRIMARY KEY,broker_id INTEGER NOT NULL,environment TEXT NOT NULL,token_id TEXT NOT NULL,
                  name TEXT NOT NULL,provider TEXT NOT NULL,kind TEXT NOT NULL,role TEXT NOT NULL,lots REAL NOT NULL,
                  enabled INTEGER NOT NULL DEFAULT 0,symbol_name TEXT NOT NULL DEFAULT 'XAUUSD',symbol_id INTEGER,
                  symbol_json TEXT,currency TEXT,balance REAL,equity REAL,unrealized REAL,margin REAL,
                  status TEXT NOT NULL DEFAULT 'pending',error TEXT,updated REAL,account_type INTEGER,UNIQUE(broker_id,environment));
                CREATE TABLE mappings(id TEXT PRIMARY KEY,master_account TEXT,master_position INTEGER,slave_account TEXT,
                  slave_position INTEGER,initial_master INTEGER,initial_slave INTEGER,label TEXT UNIQUE,status TEXT,
                  sl REAL,tp REAL,close_target INTEGER,error TEXT,latency_ms REAL,created REAL,
                  UNIQUE(master_account,master_position,slave_account));
                CREATE TABLE master_positions(account_id TEXT,position_id INTEGER,initial_volume INTEGER,volume INTEGER,side INTEGER,
                  sl REAL,tp REAL,price REAL,updated INTEGER,closed INTEGER DEFAULT 0,eligible INTEGER DEFAULT 0,
                  PRIMARY KEY(account_id,position_id));
                INSERT INTO accounts VALUES('live:1',1,'live','grant','Old Master','Pepperstone','real','master',0.1,1,'XAUUSD',10,'{}','USD',1000,1000,0,0,'connected',NULL,1,0);
                INSERT INTO mappings(id,master_account,master_position,slave_account,status,created)
                  VALUES('m1','live:1',123,'live:2','closed',1);
                INSERT INTO master_positions(account_id,position_id,initial_volume,volume,side,closed,eligible) VALUES('live:1',123,100,0,1,1,1);
            ''')
            connection.commit();connection.close()
            previous=store.DB
            try:
                store.DB=path;store.init()
                row=store.one("SELECT * FROM account_instruments WHERE account_id='live:1' AND instrument='XAUUSD'")
                self.assertEqual((row['symbol_name'],row['symbol_id'],row['lots'],row['enabled']),('XAUUSD',10,0.1,1))
                self.assertEqual(store.one("SELECT instrument FROM mappings WHERE id='m1'")['instrument'],'XAUUSD')
                self.assertEqual(store.one("SELECT instrument FROM master_positions WHERE position_id=123")['instrument'],'XAUUSD')
                columns={r[1] for r in sqlite3.connect(path).execute('PRAGMA table_info(mappings)')}
                self.assertIn('instrument',columns)
            finally:
                store.DB=previous

    def test_removed_instrument_is_not_recreated_by_migration(self):
        with tempfile.TemporaryDirectory() as directory:
            previous=store.DB
            try:
                store.DB=directory+'/copier.db';store.init();fixtures.add_account('slave-x','slave',2)
                store.execute("DELETE FROM account_instruments WHERE account_id='slave-x' AND instrument='XAUUSD'")
                store.execute("INSERT INTO account_instruments(account_id,instrument,symbol_name,lots,enabled) VALUES('slave-x','NAS100','US100.cash',0.5,1)")
                store.init()
                self.assertIsNone(store.instrument_rule('slave-x','XAUUSD'))
                self.assertIsNotNone(store.instrument_rule('slave-x','NAS100'))
            finally:
                store.DB=previous


for name in list(fixtures.EngineTests.__dict__):
    if name.startswith('test_') and name not in InstrumentCopyTests.__dict__:setattr(InstrumentCopyTests,name,None)
