"""A missing take profit is a valid trade; a missing stop loss is not copied."""
import time
import unittest
import test_engine as fixtures
from test_engine import position
from copier import store, safety
from copier.transport import M, protection_confirmed, protection_price
from copier.protocol import OpenApiModelMessages_pb2 as Model

class ZeroConnection(fixtures.FakeConnection):
    """Broker that reports 'no protection' as an explicit 0 price.

    cTrader bridges differ here: some omit stopLoss/takeProfit, others send 0.
    Both mean the position has no protection.
    """
    @staticmethod
    def zero(position):
        if not position.HasField('stopLoss'):position.stopLoss=0
        if not position.HasField('takeProfit'):position.takeProfit=0
    async def request(self, request, **kwargs):
        response = await super().request(request, **kwargs)
        if isinstance(response, M.ProtoOAExecutionEvent) and response.HasField('position'):
            self.zero(response.position)
        elif isinstance(response, M.ProtoOAReconcileRes):
            for p in response.position: self.zero(p)
        return response

class ProtectionTests(fixtures.EngineTests):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.conn = ZeroConnection()
        self.engine.connections = {'live': self.conn}

    async def tick(self):
        watchdog = safety.Watchdog(self.engine)
        await watchdog.tick()
        for task in watchdog.tasks.values(): await task
        return watchdog

    async def test_entry_without_stop_loss_is_not_copied(self):
        self.source(position()); await self.settle()
        self.assertFalse(store.rows('SELECT * FROM mappings'))
        self.assertFalse([r for r in self.conn.requests if isinstance(r, M.ProtoOANewOrderReq)])
        self.assertTrue(any('no stop loss' in a['event'] for a in store.rows('SELECT * FROM audit')))

    async def test_absent_take_profit_is_copied_and_synchronized(self):
        self.source(position(sl=2990.005)); await self.settle()
        position_row = store.one('SELECT * FROM positions')
        mapping = self.mapping()
        self.assertEqual((position_row['sl'], position_row['tp']), (2990.005, None))
        self.assertEqual((mapping['sl'], mapping['tp'], mapping['status'], mapping['error']), (2990.005, None, 'active', None))
        # A broker-reported zero must never look like a manual take-profit override.
        self.assertEqual((mapping['sl_override'], mapping['tp_override']), (0, 0))
        # Nor may it look like missing protection to the watchdog.
        await self.tick()
        self.assertFalse(store.rows('SELECT * FROM liquidations'))

    async def test_take_profit_absent_on_slave_before_amendment_is_not_a_failure(self):
        self.source(position(sl=2990, tp=3040)); await self.settle()
        # The trader removes the take profit on the master only.
        self.source(position(sl=2990, stamp=int(time.time()*1000)+1000)); await self.settle()
        mapping = self.mapping()
        self.assertIsNone(store.one('SELECT * FROM positions')['tp'])
        self.assertEqual(mapping['error'], None)
        self.assertNotEqual(store.setting('safety_latched'), 'true')
        self.assertFalse(store.rows('SELECT * FROM liquidations'))

    async def test_master_without_take_profit_still_gets_role_entry(self):
        self.source(position(sl=2990)); await self.settle()
        self.assertEqual(self.mapping()['status'], 'active')
        await self.tick()
        self.assertFalse(store.rows('SELECT * FROM liquidations'))

    async def test_removing_master_stop_loss_keeps_slave_protected(self):
        self.source(position(sl=2990, tp=3040)); await self.settle()
        self.source(position(stamp=int(time.time()*1000)+1000)); await self.settle()
        self.assertIsNone(store.one('SELECT * FROM master_positions')['sl'])
        self.assertEqual(store.one('SELECT * FROM positions')['sl'], 2990)
        # An expired protection deadline must not read the kept stop loss as a mismatch.
        watchdog = safety.Watchdog(self.engine)
        watchdog.since[(self.mapping()['id'], 'protection')] = time.monotonic() - 10
        await watchdog.tick()
        self.assertFalse(store.rows('SELECT * FROM liquidations'))

    async def test_entry_without_stop_loss_audits_the_skipped_relay_hop(self):
        self.source(position(tp=3040)); await self.settle()
        self.assertFalse(store.rows('SELECT * FROM master_positions WHERE eligible=1'))
        self.assertFalse([r for r in self.conn.requests if isinstance(r, M.ProtoOANewOrderReq)])

def request(tp=None,sl=None):
    message=M.ProtoOAAmendPositionSLTPReq(ctidTraderAccountId=2,positionId=123,trailingStopLoss=False)
    if sl is not None:message.stopLoss=sl
    if tp is not None:message.takeProfit=tp
    return message

def event(tp=None,sl=None):
    p=Model.ProtoOAPosition(positionId=123,tradeData=Model.ProtoOATradeData(symbolId=10,volume=100,tradeSide=1),positionStatus=1,swap=0)
    if sl is not None:p.stopLoss=sl
    if tp is not None:p.takeProfit=tp
    return M.ProtoOAExecutionEvent(ctidTraderAccountId=2,executionType=4,position=p)

class ProtectionPriceTests(unittest.TestCase):
    def test_zero_and_absent_prices_are_the_same_state(self):
        self.assertIsNone(protection_price(event().position,'stopLoss'))
        self.assertIsNone(protection_price(event(sl=0).position,'stopLoss'))
        self.assertEqual(protection_price(event(sl=2990).position,'stopLoss'),2990)

    def test_amendment_without_take_profit_confirms_against_explicit_zero(self):
        self.assertTrue(protection_confirmed(request(sl=2990),event(sl=2990,tp=0)))
        self.assertTrue(protection_confirmed(request(sl=2990),event(sl=2990)))
        self.assertFalse(protection_confirmed(request(sl=2990),event(sl=2991,tp=0)))

# Import fixtures without running inherited tests a second time.
for name in list(fixtures.EngineTests.__dict__):
    if name.startswith('test_') and name not in ProtectionTests.__dict__:setattr(ProtectionTests,name,None)
