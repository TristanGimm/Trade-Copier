"""Loss proximity levels and profit goal progress (display only)."""
import tempfile
import time
import unittest

from copier import store, risk
from test_engine import add_account


class RiskGoalTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.old = store.DB
        store.DB = self.tmp.name + '/risk.db'
        store.init()
        add_account('slave', 'slave', 2)
        store.execute("UPDATE accounts SET equity=80000,balance=80000,updated=? WHERE id='slave'", (time.time(),))
        store.execute('INSERT INTO risk_limits VALUES(?,?,?,?,?)', ('slave', 80000, 8000, 4000, 20))

    def tearDown(self):
        store.DB = self.old
        self.tmp.cleanup()

    def equity(self, value):
        store.execute("UPDATE accounts SET equity=?,updated=? WHERE id='slave'", (value, time.time()))
        return risk.view(store.account('slave'))

    def goals(self, *rows):
        store.execute("DELETE FROM profit_goals WHERE account_id='slave'")
        for position, (label, target, reference) in enumerate(rows):
            store.execute('INSERT INTO profit_goals VALUES(?,?,?,?,?,?)', ('slave', position, label, target, reference, time.time()))

    def test_loss_bar_level_follows_proximity_to_limit(self):
        self.assertEqual(self.equity(79000)['total']['level'], 'safe')
        self.assertEqual(self.equity(76000)['total']['level'], 'watch')
        self.assertEqual(self.equity(73500)['total']['level'], 'danger')
        self.assertTrue(self.equity(73500)['total']['warning'])
        self.assertEqual(self.equity(71000)['total']['level'], 'breached')
        self.assertTrue(self.equity(71000)['total']['breached'])
        self.assertEqual(self.equity(71000)['total']['used_pct'], 100)

    def test_daily_loss_bar_also_carries_level(self):
        store.execute("INSERT INTO risk_days VALUES('slave',?,?,'manual')", (risk.day_key(), 80000))
        view = risk.view(store.account('slave'))
        self.assertEqual(view['daily']['level'], 'safe')
        self.equity(76300)
        self.assertEqual(risk.view(store.account('slave'))['daily']['level'], 'danger')

    def test_goal_progress_chains_from_previous_target(self):
        self.goals(('Verification 1 · Step 1', 8000, None), ('Eval 2 · Step 2', 4000, None))
        view = risk.view(store.account('slave'))
        first, second = view['goals']
        self.assertEqual((first['label'], first['reference'], first['target'], first['pct'], first['achieved']), ('Verification 1 · Step 1', 80000, 8000, 0, False))
        self.assertEqual((second['reference'], second['target'], second['pct'], second['achieved']), (88000, 4000, 0, False))

        self.equity(84000)
        first, second = risk.view(store.account('slave'))['goals']
        self.assertEqual((first['earned'], first['pct'], first['remaining'], first['achieved']), (4000, 50, 4000, False))
        self.assertEqual((second['earned'], second['pct']), (-4000, 0))

        self.equity(88400)
        first, second = risk.view(store.account('slave'))['goals']
        self.assertTrue(first['achieved']); self.assertEqual(first['pct'], 100)
        self.assertEqual((second['earned'], second['pct'], second['achieved']), (400, 10, False))

        self.equity(93000)
        first, second = risk.view(store.account('slave'))['goals']
        self.assertTrue(first['achieved'] and second['achieved'])
        self.assertEqual(second['pct'], 100)

    def test_goal_with_manual_starting_balance(self):
        self.goals(('Manual', 5000, 75000))
        goal = risk.view(store.account('slave'))['goals'][0]
        self.assertEqual((goal['reference'], goal['reference_manual'], goal['earned'], goal['pct']), (75000, True, 5000, 100))
        self.assertTrue(goal['achieved'])

    def test_goal_without_reference_or_risk_config_is_not_invented(self):
        store.execute("DELETE FROM risk_limits WHERE account_id='slave'")
        self.goals(('Funded goal', 5000, None))
        view = risk.view(store.account('slave'))
        self.assertIsNone(view['config'])
        self.assertIsNone(view['goals'][0]['reference'])
        self.assertIsNone(view['goals'][0]['earned'])
        self.assertEqual(view['goals'][0]['pct'], 0)
        self.assertFalse(view['goals'][0]['achieved'])

    def test_no_risk_config_and_no_goals_stays_empty(self):
        store.execute("DELETE FROM risk_limits WHERE account_id='slave'")
        self.assertIsNone(risk.view(store.account('slave')))

