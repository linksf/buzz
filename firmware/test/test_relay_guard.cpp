#include <cassert>
#include <cstdint>
#include <cstdio>
#include <initializer_list>
#include "../src/relay_guard.h"

static int g_failures = 0;

#define EXPECT(cond)                                                           \
  do {                                                                         \
    if (!(cond)) {                                                             \
      std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);              \
      g_failures++;                                                            \
    }                                                                          \
  } while (0)

static RelayGuard makeGuard() {
  return RelayGuard({400, 1000});
}

static void test_startup_is_idle_and_off() {
  RelayGuard g = makeGuard();
  g.reset(0);
  EXPECT(g.phase() == RelayPhase::Idle);
  EXPECT(!g.energized());
  EXPECT(g.remainingMs(0) == 0);
}

static void test_boot_trigger_is_consumed_not_fired() {
  RelayGuard g = makeGuard();
  g.reset(10);
  EXPECT(!g.onTrigger(42, 10));
  EXPECT(!g.energized());
  EXPECT(g.phase() == RelayPhase::Idle);
}

static void test_first_new_trigger_starts_pulse() {
  RelayGuard g = makeGuard();
  g.reset(0);
  g.onTrigger(1, 0);
  EXPECT(g.onTrigger(2, 50));
  EXPECT(g.energized());
  EXPECT(g.phase() == RelayPhase::Pulse);
  EXPECT(g.remainingMs(50) == 400);
}

static void test_pulse_ends_at_max_on_time() {
  RelayGuard g = makeGuard();
  g.reset(0);
  g.onTrigger(1, 0);
  g.onTrigger(2, 0);
  g.tick(399);
  EXPECT(g.energized());
  EXPECT(g.phase() == RelayPhase::Pulse);
  g.tick(400);
  EXPECT(!g.energized());
  EXPECT(g.phase() == RelayPhase::Cooldown);
  EXPECT(g.remainingMs(400) == 600);
}

static void test_repeat_trigger_does_not_extend_pulse() {
  RelayGuard g = makeGuard();
  g.reset(0);
  g.onTrigger(1, 0);
  g.onTrigger(2, 0);
  EXPECT(!g.onTrigger(3, 200));
  g.tick(400);
  EXPECT(!g.energized());
  EXPECT(g.phase() == RelayPhase::Cooldown);
}

static void test_repeat_same_id_ignored() {
  RelayGuard g = makeGuard();
  g.reset(0);
  g.onTrigger(1, 0);
  EXPECT(g.onTrigger(2, 0));
  EXPECT(!g.onTrigger(2, 10));
}

static void test_queued_trigger_during_busy_does_not_fire_after() {
  RelayGuard g = makeGuard();
  g.reset(0);
  g.onTrigger(1, 0);
  g.onTrigger(2, 0);
  g.onTrigger(3, 100);
  g.tick(400);
  g.tick(1000);
  EXPECT(g.phase() == RelayPhase::Idle);
  EXPECT(!g.energized());
  EXPECT(!g.onTrigger(3, 1000));
}

static void test_cooldown_blocks_new_pulse() {
  RelayGuard g = makeGuard();
  g.reset(0);
  g.onTrigger(1, 0);
  g.onTrigger(2, 0);
  g.tick(400);
  EXPECT(!g.onTrigger(4, 500));
  EXPECT(!g.energized());
  g.tick(999);
  EXPECT(g.phase() == RelayPhase::Cooldown);
  EXPECT(!g.onTrigger(5, 999));
  g.tick(1000);
  EXPECT(g.phase() == RelayPhase::Idle);
  EXPECT(g.onTrigger(6, 1000));
  EXPECT(g.energized());
}

static void test_ignores_indefinite_on_command() {
  RelayGuard g = makeGuard();
  g.reset(0);
  g.applyOnCommand(true, 0);
  EXPECT(!g.energized());
  EXPECT(g.phase() == RelayPhase::Idle);
}

static void test_status_fields() {
  RelayGuard g = makeGuard();
  g.reset(0);
  g.onTrigger(1, 0);
  g.onTrigger(2, 0);
  RelayStatus s = g.status(100);
  EXPECT(s.energized);
  EXPECT(s.phase == RelayPhase::Pulse);
  EXPECT(s.remainingMs == 300);
}

static void test_variable_duration_and_cap() {
  for (uint32_t requested : {1u, 735u, 2000u, 9000u}) {
    RelayGuard g({2000, 5000});
    g.reset(0); g.onTrigger(1, 0);
    EXPECT(g.onTrigger(2, 10, requested));
    const uint32_t duration = requested > 2000 ? 2000 : requested;
    EXPECT(g.pulseMs() == duration);
    g.tick(10 + duration - 1); EXPECT(g.energized());
    EXPECT(!g.onTrigger(3, 10 + duration - 1, 2000));
    g.tick(10 + duration); EXPECT(!g.energized());
    EXPECT(g.remainingMs(10 + duration) == 3000);
    EXPECT(!g.onTrigger(4, 10 + duration + 2999, 2000));
    g.tick(10 + duration + 3000);
    EXPECT(!g.onTrigger(4, 10 + duration + 3000, 2000));
    EXPECT(!g.onTrigger(2, 10 + duration + 3000, 2000));
    EXPECT(g.onTrigger(5, 10 + duration + 3000, 735));
  }
}

int main() {
  test_variable_duration_and_cap();
  test_startup_is_idle_and_off();
  test_boot_trigger_is_consumed_not_fired();
  test_first_new_trigger_starts_pulse();
  test_pulse_ends_at_max_on_time();
  test_repeat_trigger_does_not_extend_pulse();
  test_repeat_same_id_ignored();
  test_queued_trigger_during_busy_does_not_fire_after();
  test_cooldown_blocks_new_pulse();
  test_ignores_indefinite_on_command();
  test_status_fields();
  if (g_failures) {
    std::printf("%d failure(s)\n", g_failures);
    return 1;
  }
  std::printf("all relay_guard tests passed\n");
  return 0;
}
