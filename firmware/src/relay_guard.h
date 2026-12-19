#pragma once

#include <stdint.h>

enum class RelayPhase : uint8_t { Idle = 0, Pulse = 1, Cooldown = 2 };

struct RelayGuardConfig {
  uint32_t maxOnMs;
  uint32_t periodMs;
};

struct RelayStatus {
  bool energized;
  RelayPhase phase;
  uint32_t remainingMs;
};

// Bounded pulse + cooldown. Independent of network. Triggers never queue or
// extend an active pulse. The legacy indefinite "on" command is ignored.
class RelayGuard {
 public:
  explicit RelayGuard(RelayGuardConfig cfg) : cfg_(cfg) {}

  void reset(uint32_t nowMs) {
    (void)nowMs;
    phase_ = RelayPhase::Idle;
    energized_ = false;
    armed_ = false;
    lastTrigger_ = 0;
    pulseStartMs_ = 0;
  }

  bool onTrigger(uint64_t triggerId, uint32_t nowMs, uint32_t requestedMs = 0) {
    tick(nowMs);
    if (!armed_) {
      lastTrigger_ = triggerId;
      armed_ = true;
      return false;
    }
    if (triggerId <= lastTrigger_) {
      return false;
    }
    lastTrigger_ = triggerId;
    if (phase_ != RelayPhase::Idle) {
      return false;
    }
    pulseMs_ = requestedMs == 0 || requestedMs > cfg_.maxOnMs ? cfg_.maxOnMs : requestedMs;
    cycleMs_ = pulseMs_ + (cfg_.periodMs - cfg_.maxOnMs);
    phase_ = RelayPhase::Pulse;
    pulseStartMs_ = nowMs;
    energized_ = true;
    return true;
  }

  void tick(uint32_t nowMs) {
    if (phase_ == RelayPhase::Pulse) {
      if (elapsed(nowMs, pulseStartMs_) >= pulseMs_) {
        energized_ = false;
        phase_ = RelayPhase::Cooldown;
      }
    }
    if (phase_ == RelayPhase::Cooldown) {
      if (elapsed(nowMs, pulseStartMs_) >= cycleMs_) {
        phase_ = RelayPhase::Idle;
        energized_ = false;
      }
    }
  }

  void applyOnCommand(bool on, uint32_t nowMs) {
    (void)on;
    tick(nowMs);
  }

  bool energized() const { return energized_; }
  RelayPhase phase() const { return phase_; }

  uint32_t remainingMs(uint32_t nowMs) const {
    if (phase_ == RelayPhase::Pulse) {
      uint32_t end = pulseStartMs_ + pulseMs_;
      uint32_t gone = elapsed(nowMs, pulseStartMs_);
      return gone >= pulseMs_ ? 0 : (end - nowMs);
    }
    if (phase_ == RelayPhase::Cooldown) {
      uint32_t gone = elapsed(nowMs, pulseStartMs_);
      return gone >= cycleMs_ ? 0 : (pulseStartMs_ + cycleMs_ - nowMs);
    }
    return 0;
  }

  RelayStatus status(uint32_t nowMs) const {
    RelayStatus s;
    s.energized = energized_;
    s.phase = phase_;
    s.remainingMs = remainingMs(nowMs);
    return s;
  }

  uint32_t pulseMs() const { return pulseMs_; }
  uint32_t maxOnMs() const { return cfg_.maxOnMs; }
  uint32_t periodMs() const { return cfg_.periodMs; }

  const char *phaseName() const {
    switch (phase_) {
    case RelayPhase::Pulse:
      return "pulse";
    case RelayPhase::Cooldown:
      return "cooldown";
    default:
      return "idle";
    }
  }

 private:
  static uint32_t elapsed(uint32_t nowMs, uint32_t startMs) {
    return nowMs - startMs;
  }

  RelayGuardConfig cfg_;
  RelayPhase phase_ = RelayPhase::Idle;
  bool energized_ = false;
  bool armed_ = false;
  uint64_t lastTrigger_ = 0;
  uint32_t pulseStartMs_ = 0;
  uint32_t pulseMs_ = 0;
  uint32_t cycleMs_ = 0;
};
