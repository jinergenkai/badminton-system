import 'dart:async';
import 'dart:math';
import 'package:flutter/material.dart';
import 'package:get/get.dart';
import 'package:audioplayers/audioplayers.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:voice_counter/services/tts_service.dart';
import '../models/hype_state_snapshot.dart';
import '../models/hype_display_event.dart';
import 'package:voice_counter/services/audio_settings.dart';
import 'package:voice_counter/services/sound_library_service.dart';
import 'package:voice_counter/services/voice_clip_service.dart';

class HypeVoiceController extends GetxController {
  final AudioPlayer _audioPlayer = AudioPlayer();
  final List<HypeStateSnapshot> _historyStack = [];

  final RxBool isEnabled = true.obs;
  final RxDouble volume = 1.0.obs; // same level as the score voice

  final RxString currentStreakTeam = ''.obs;
  final RxInt streakCount = 0.obs;
  final Rx<HypeDisplayEvent?> displayEvent = Rx<HypeDisplayEvent?>(null);
  DateTime? _lastEventTime;

  // Set to true the first time a team has trailed by >=4 within the current
  // match; cleared when that team scores and reaches tied/leading (comeback
  // fired). Allowed to be re-armed if the team later trails again by 4+.
  bool _comebackPendingA = false;
  bool _comebackPendingB = false;

  // Global play count per line and per file, for least-played-random selection.
  // Single namespace for the whole match: a file selected from one pool
  // cannot immediately re-fire from another pool that also contains it.
  // Reset on resetState (new match), restored from snapshot on undo.
  final Map<String, int> _playCounts = {};

  static const int _setPoint = 21;
  static const int _comebackDeficitThreshold = 4;

  /// Chance that an ordinary point (no streak, nothing else matched) still
  /// gets a hype line, so the court hears more than streak calls.
  static const double anyPointChance = 0.25;

  /// Chance that a lone point (no streak) calls the score situation: far
  /// behind, far ahead, level. Those hold for many points in a row, so
  /// speaking every time would be a drone; during a streak they always join.
  static const double situationChance = 0.5;
  final Random _rng = Random();

  /// When each trigger fires — the conditions are code, in
  /// [_triggerMatches]; what they play is the Sound Library. A trigger in
  /// sound_library.json that is not listed here never fires.
  static const Map<String, String> triggerLabels = {
    'manual_trigger': 'Band: long-press (old band build)',
    'manual_sieu_pham': 'Band picker: Nice shot',
    'manual_dap_cau': 'Band picker: Smash',
    'manual_ra_ngoai': 'Band picker: Out',
    'manual_hut_luoi': 'Band picker: Miss / Net',
    'manual_ca_khia': 'Band picker: Roast',
    'match_end': 'Set won',
    'crucial_moment': 'Set point / 20-all and up',
    'deuce': 'Tied at 20-all and up',
    'set_point': 'One point from winning the set (leading)',
    'shutdown': 'Ends an opponent streak of 3+',
    'comeback': 'Back level after trailing by 4+',
    'streak_5_plus': 'Streak of 5 or more',
    'streak_4': 'Streak of exactly 4',
    'streak_high': 'Streak of 4 or more',
    'streak_3': 'Streak of exactly 3',
    'streak_2': 'Streak of exactly 2',
    'streak_low': 'Streak of 2 or 3',
    'random_meme': 'Any streak of 2+ (mixed in)',
    'trailing': 'Scores but still 4+ behind (cheer them on)',
    'big_lead': 'Scores and leads by 5+',
    'level': 'Tied, 5-all to 19-all',
    'first_point_of_match': 'New set starts',
    'first_point': 'First point of the set is scored',
    'any_point': 'Any other point (25% chance)',
  };

  SoundLibraryService? get _lib => SoundLibraryService.maybe;

  String _getDisplayText(String id) =>
      (_lib?.sound(id) ?? SoundDef.fromFileId(id)).display;

  Color _glowColor(String id) {
    switch (_lib?.sound(id)?.glow) {
      case 'legendary':
        return Colors.amberAccent;
      case 'fire':
        return Colors.deepOrangeAccent;
      case 'danger':
        return Colors.redAccent;
    }
    return Colors.cyanAccent; // default streaks
  }

  // Called after hype audio finishes (or immediately if no hype queued)
  Function? onPlaybackCompleted;

  // Called when a sound has no file and no rendered clip yet — ScoreController
  // injects this to speak it via TTS (the clip is rendered for next time).
  Function(String text)? onTtsFallback;

  int _lastOpponentStreak = 0;
  int _maxDeficitTeamA = 0;
  int _maxDeficitTeamB = 0;

  String? _pendingHypeId;

  static const String _prefPrefix = 'hype_';

  @override
  void onInit() {
    super.onInit();
    _loadPreferences();
    _setupAudio();
  }

  Future<void> _loadPreferences() async {
    final prefs = await SharedPreferences.getInstance();
    isEnabled.value = prefs.getBool('${_prefPrefix}enabled') ?? true;
    // Clamped: a level above 100% may be saved from a build that allowed it.
    volume.value = (prefs.getDouble('${_prefPrefix}volume') ?? 1.0).clamp(0.0, 1.0);
  }

  Future<void> savePreferences() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool('${_prefPrefix}enabled', isEnabled.value);
    await prefs.setDouble('${_prefPrefix}volume', volume.value);
  }

  void _setupAudio() {
    // Request NO audio focus so hype voice lines mix on top of tension music
    // instead of pausing/ducking it — both are meant to play together.
    _audioPlayer.setAudioContext(AudioContext(
      android: AudioContextAndroid(
        audioFocus: AndroidAudioFocus.none,
        contentType: AndroidContentType.music,
        usageType: AndroidUsageType.media,
        stayAwake: false,
        isSpeakerphoneOn: false,
      ),
    ));
    // Own level times the master, re-applied whenever either one moves.
    void applyVol() {
      final m = AudioSettings.maybe;
      _audioPlayer.setVolume(m == null ? volume.value : m.scale(volume.value));
    }
    applyVol();
    volume.listen((_) => applyVol());
    AudioSettings.maybe?.masterVolume.listen((_) => applyVol());
    // Fire onPlaybackCompleted when audio finishes naturally
    _audioPlayer.onPlayerComplete.listen((_) {
      onPlaybackCompleted?.call();
    });
  }

  void processScoreUpdate(int oldA, int oldB, int newA, int newB, {String? manualHype}) {
    if (!isEnabled.value) return;

    try {
      // Snapshot pre-event state for undo
      _historyStack.add(HypeStateSnapshot(
        currentStreakTeam: currentStreakTeam.value,
        streakCount: streakCount.value,
        lastOpponentStreak: _lastOpponentStreak,
        maxDeficitTeamA: _maxDeficitTeamA,
        maxDeficitTeamB: _maxDeficitTeamB,
        comebackPendingA: _comebackPendingA,
        comebackPendingB: _comebackPendingB,
        playCounts: Map<String, int>.from(_playCounts),
      ));
      if (_historyStack.length > 20) _historyStack.removeAt(0);

      final String scoringTeam = newA > oldA ? 'A' : 'B';

      // Streak tracking
      if (currentStreakTeam.value == scoringTeam) {
        streakCount.value++;
      } else {
        _lastOpponentStreak = streakCount.value;
        currentStreakTeam.value = scoringTeam;
        streakCount.value = 1;
      }

      // Deficit tracking (legacy max-ever)
      final int deficitA = newB - newA;
      final int deficitB = newA - newB;
      if (deficitA > _maxDeficitTeamA) _maxDeficitTeamA = deficitA;
      if (deficitB > _maxDeficitTeamB) _maxDeficitTeamB = deficitB;

      // Arm comeback flag for the team currently trailing by >=4. Sticky until
      // that team scores back to tied/leading and the comeback trigger fires.
      if (deficitA >= _comebackDeficitThreshold) _comebackPendingA = true;
      if (deficitB >= _comebackDeficitThreshold) _comebackPendingB = true;

      // A picked line on the set-winning point gives way to the set-won call.
      if (manualHype != null && !_hasWinner(newA, newB)) {
        // Check if manualHype is a trigger ID (for randomization from pool)
        final bool isTrigger = _lib?.trigger(manualHype) != null;
        if (isTrigger) {
          print('🔥 [Hype] Manual trigger group: $manualHype');
          _prepareHype([manualHype]);
        } else {
          print('🔥 [Hype] Manual specific sound: $manualHype');
          _prepareHypeDirectly(manualHype);
        }
        return;
      }

      final List<String> matched = _evaluateTriggers(newA, newB, scoringTeam);
      if (matched.isNotEmpty) {
        // Comeback consumes the pending flag for the scoring team.
        if (matched.contains('comeback')) {
          if (scoringTeam == 'A') {
            _comebackPendingA = false;
          } else {
            _comebackPendingB = false;
          }
        }
        _prepareHype(matched);
      }
    } catch (e) {
      print('🔥 [Hype] processScoreUpdate error: $e');
    }
  }

  void _prepareHypeDirectly(String voiceId) {
    _pendingHypeId = voiceId;

    // Trigger display overlay immediately
    // How much of the K.O overlay shows is the graphics level (Settings).
    displayEvent.value = HypeDisplayEvent(
      voiceId: voiceId,
      displayText: _getDisplayText(voiceId),
      team: currentStreakTeam.value.isEmpty ? 'A' : currentStreakTeam.value,
      glowColor: _glowColor(voiceId),
    );
    Future.delayed(const Duration(milliseconds: 1800), () {
      if (displayEvent.value?.voiceId == voiceId) {
        displayEvent.value = null;
      }
    });
    print('🔥 [Hype] Manual trigger via score update: $voiceId');
  }

  Future<void> playManualHype(String voiceId) async {
    // 1. Set as pending (overwrites auto-hype for the next playback slot)
    _pendingHypeId = voiceId;

    // 2. Trigger display overlay immediately
    // How much of the K.O overlay shows is the graphics level (Settings).
    displayEvent.value = HypeDisplayEvent(
      voiceId: voiceId,
      displayText: _getDisplayText(voiceId),
      team: currentStreakTeam.value.isEmpty ? 'A' : currentStreakTeam.value,
      glowColor: _glowColor(voiceId),
    );
    Future.delayed(const Duration(milliseconds: 1800), () {
      if (displayEvent.value?.voiceId == voiceId) {
        displayEvent.value = null;
      }
    });

    // 3. Play logic:
    // If TTS is active, we do nothing. ScoreController.onSpeechCompleted will
    // eventually call playHype() which will pick up our _pendingHypeId.
    // If TTS is silent, play immediately.
    try {
      final ttsService = Get.find<TtsService>();
      if (!ttsService.isSpeaking.value) {
        await playHype();
      }
    } catch (e) {
      // Fallback if TtsService not found
      await playHype();
    }
  }

  /// Sound check: one hype clip at the current hype volume, bypassing the
  /// triggers and the on/off switch.
  Future<void> preview() async {
    final lib = _lib;
    if (lib == null) return;
    for (final t in const ['streak_2', 'streak_3', 'streak_5_plus', 'first_point_of_match']) {
      final pool = lib.pool(t).where((id) => lib.isBundled(id) || lib.hasUserFile(id));
      if (pool.isNotEmpty) return previewSound(pool.first);
    }
  }

  /// Plays [id] now, the way a match would (same player, same volume),
  /// ignoring the on/off switches. A line never rendered is rendered first,
  /// so a preview always sounds like the real thing.
  Future<void> previewSound(String id) async {
    final src = await _lib?.source(id);
    if (src == null) return;
    if (src.kind == SoundKind.ttsLive) {
      final path = await VoiceClipService.maybe?.prepare(src.value);
      if (path == null) return;
      return _playFile(path);
    }
    await _play(src);
  }

  /// Sound check: a TTS hype line — the first custom one, or a sample.
  Future<void> previewTtsLine() {
    final custom = _lib?.sounds.where((d) => d.custom && !(_lib?.hasUserFile(d.id) ?? false));
    return previewText((custom == null || custom.isEmpty) ? 'Đỉnh nóc kịch trần!' : custom.first.text);
  }

  /// Any text as a hype line would sound (rendered + cached first).
  Future<void> previewText(String text) async {
    if (text.trim().isEmpty) return;
    final path = await VoiceClipService.maybe?.prepare(text.trim());
    if (path != null) await _playFile(path);
  }

  Future<void> _play(SoundSource src) => src.kind == SoundKind.asset
      ? _audioPlayer.play(AssetSource(src.value))
      : _playFile(src.value);

  Future<void> _playFile(String path) => _audioPlayer.play(DeviceFileSource(path));

  Future<void> stopAudio() async {
    _pendingHypeId = null;
    await _audioPlayer.stop();
  }

  /// Returns ALL matched trigger ids at the top priority (so their pools can
  /// be merged in `_prepareHype`). Empty list if nothing matched.
  ///
  /// Same-priority triggers are intentionally additive: e.g. when streak=2
  /// both `streak_low` (generic) and `streak_2` (audio says "double") match
  /// at priority 50 and their pools merge.
  List<String> _evaluateTriggers(int newA, int newB, String scoringTeam) {
    int highestPriority = -1;
    final List<String> winners = [];

    for (final trigger in _lib?.triggers ?? const <TriggerDef>[]) {
      final String id = trigger.id;
      final int priority = trigger.priority;

      if (!_triggerMatches(id, newA, newB, scoringTeam)) continue;
      if (priority > highestPriority) {
        highestPriority = priority;
        winners
          ..clear()
          ..add(id);
      } else if (priority == highestPriority) {
        winners.add(id);
      }
    }
    return winners;
  }

  bool _triggerMatches(String id, int newA, int newB, String scoringTeam) {
    switch (id) {
      case 'match_end':
        return _hasWinner(newA, newB);

      case 'crucial_moment':
        // Tied at setPoint-1 or higher; OR exactly at setPoint-1 while leading.
        if (newA >= _setPoint - 1 && newA == newB) return true;
        if (newA == _setPoint - 1 && newA > newB) return true;
        if (newB == _setPoint - 1 && newB > newA) return true;
        return false;

      case 'deuce':
        return isDeuce(newA, newB);

      case 'set_point':
        return isSetPoint(newA, newB);

      case 'streak_high':
        return streakCount.value >= 4;

      case 'streak_4':
        return streakCount.value == 4;

      case 'streak_5_plus':
        return streakCount.value >= 5;

      case 'comeback':
        final bool pending = scoringTeam == 'A' ? _comebackPendingA : _comebackPendingB;
        if (!pending) return false;
        // Scoring brought scoring team to tied or leading.
        return scoringTeam == 'A' ? newA >= newB : newB >= newA;

      case 'streak_low':
        final int s = streakCount.value;
        return s >= 2 && s <= 3;

      case 'streak_2':
        return streakCount.value == 2;

      case 'streak_3':
        return streakCount.value == 3;

      case 'shutdown':
        return _lastOpponentStreak >= 3 && streakCount.value == 1;

      case 'random_meme':
        // Merges with whichever same-priority streak triggers are matching;
        // selection within the merged pool keeps these "meme" files in
        // rotation alongside the regular streak voices.
        return streakCount.value >= 2;

      case 'trailing':
        return isTrailing(newA, newB, scoringTeam) && _callSituation();

      case 'big_lead':
        return isBigLead(newA, newB, scoringTeam) && _callSituation();

      case 'level':
        return isLevel(newA, newB) && _callSituation();

      case 'first_point':
        return newA + newB == 1;

      case 'any_point':
        // Lowest priority: only plays when nothing else matched this point.
        return streakCount.value == 1 && _rng.nextDouble() < anyPointChance;

      case 'first_point_of_match':
      case 'manual_trigger':
      case 'manual_sieu_pham':
      case 'manual_dap_cau':
      case 'manual_ra_ngoai':
      case 'manual_hut_luoi':
      case 'manual_ca_khia':
        // Not auto-matched from score events. first_point_of_match is fired
        // explicitly via playStartOfMatchHype(); manual_trigger goes through
        // playManualHype() or the manualHype param.
        return false;
    }
    return false;
  }

  bool _callSituation() => streakCount.value >= 2 || _rng.nextDouble() < situationChance;

  /// The team that just scored is still 4 or more behind.
  static bool isTrailing(int a, int b, String scoringTeam) =>
      (scoringTeam == 'A' ? b - a : a - b) >= 4;

  /// The team that just scored leads by 5 or more.
  static bool isBigLead(int a, int b, String scoringTeam) =>
      (scoringTeam == 'A' ? a - b : b - a) >= 5;

  /// Tied in mid-set; from 20-all on it is [isDeuce].
  static bool isLevel(int a, int b) => a == b && a >= 5 && a < _setPoint - 1;

  bool _hasWinner(int a, int b) => setWon(a, b);

  static bool setWon(int a, int b) {
    if (a == 30 || b == 30) return true;
    if (a >= _setPoint && (a - b) >= 2) return true;
    if (b >= _setPoint && (b - a) >= 2) return true;
    return false;
  }

  /// Tied at 20-all or later.
  static bool isDeuce(int a, int b) => a == b && a >= _setPoint - 1;

  /// The leader's next point wins the set (20-18, 22-21, 29-28...).
  static bool isSetPoint(int a, int b) {
    if (a == b || setWon(a, b)) return false;
    return a > b ? setWon(a + 1, b) : setWon(a, b + 1);
  }

  void _prepareHype(List<String> triggerIds) {
    if (triggerIds.isEmpty) return;

    // Merge pools (deduped, order-preserved) across all matched triggers.
    final List<String> mergedPool = [];
    final Set<String> seen = {};
    final settings = AudioSettings.maybe;
    for (final id in triggerIds) {
      final pool = _lib?.playablePool(
            id,
            voices: settings?.hypeVoices.toSet() ?? const {...HypeVoice.all},
            spicy: settings?.spicyHype.value ?? false,
          ) ??
          const <String>[];
      for (final f in pool) {
        if (seen.add(f)) mergedPool.add(f);
      }
    }
    if (mergedPool.isEmpty) {
      print('🔥 [Hype] Empty merged pool for triggers: $triggerIds');
      return;
    }

    final String chosen = _chooseFromPool(mergedPool);
    _pendingHypeId = chosen;

    print('🔥 [Hype] Triggers: $triggerIds → pending: $chosen');

    // Emit display event for full-screen overlay
    // How much of the K.O overlay shows is the graphics level (Settings).
    // Allow interruption if the previous event has been showing for a while (2.5s+)
    final now = DateTime.now();
    if (displayEvent.value != null && _lastEventTime != null) {
      if (now.difference(_lastEventTime!).inMilliseconds < 1500) {
        print('🔥 [Hype] Overlay too recent, skipping: $chosen');
        return;
      }
    }

    _lastEventTime = now;
    displayEvent.value = HypeDisplayEvent(
      voiceId: chosen,
      displayText: _getDisplayText(chosen),
      team: currentStreakTeam.value.isEmpty ? 'A' : currentStreakTeam.value,
      glowColor: _glowColor(chosen),
    );
    // Auto-clear after overlay animation completes (~1.5s)
    Future.delayed(const Duration(milliseconds: 1800), () {
      if (displayEvent.value?.voiceId == chosen) {
        displayEvent.value = null;
      }
    });
  }

  /// Least-played random over GLOBAL counts, see [pickLeastPlayed].
  String _chooseFromPool(List<String> pool) =>
      pickLeastPlayed(pool, (id) => _lib?.sound(id)?.text ?? id, _playCounts, _rng);

  /// Picks a LINE uniformly among the least-played ones, then its
  /// least-played recording. Two takes of the same words (v1 and v2, or Mai
  /// Anh and Lyria) share one turn, so a line with two takes is not heard
  /// twice as often. A line shared between pools rotates more slowly than a
  /// pool-exclusive one, by design. Counts are bumped in [counts].
  static String pickLeastPlayed(
    List<String> pool, String Function(String id) textOf, Map<String, int> counts, Random rng) {
    String lineOf(String id) =>
        'line:${textOf(id).toLowerCase().replaceAll(RegExp(r'[\s!?.,…:]+'), ' ').trim()}';
    List<String> least(Iterable<String> keys) {
      final min = keys.map((k) => counts[k] ?? 0).reduce((a, b) => a < b ? a : b);
      return [for (final k in keys) if ((counts[k] ?? 0) == min) k];
    }

    final lines = least({for (final id in pool) lineOf(id)});
    final line = lines[rng.nextInt(lines.length)];
    final takes = least([for (final id in pool) if (lineOf(id) == line) id]);
    final chosen = takes[rng.nextInt(takes.length)];
    counts[line] = (counts[line] ?? 0) + 1;
    counts[chosen] = (counts[chosen] ?? 0) + 1;
    return chosen;
  }

  /// Play pending hype. Called after TTS finishes.
  Future<void> playHype() async {
    // Music mode never speaks. Gated here as well as at the call site so any
    // other path into the chain — undo, manual trigger — stays silent too.
    // onPlaybackCompleted is still fired: the chain must not stall.
    if (AudioSettings.maybe?.isMusicMode == true) {
      onPlaybackCompleted?.call();
      return;
    }
    if (_pendingHypeId == null || !isEnabled.value) {
      onPlaybackCompleted?.call();
      return;
    }

    final String id = _pendingHypeId!;
    _pendingHypeId = null;

    final src = await _lib?.source(id);
    if (src == null) {
      print('🔥 [Hype] Unknown sound: $id');
      onPlaybackCompleted?.call();
      return;
    }
    if (src.kind == SoundKind.ttsLive) {
      print('🔥 [Hype] $id: no clip yet, spoken live');
      _doTtsFallback(src.value);
      return;
    }
    try {
      await _play(src);
      print('🔥 [Hype] Playing: $id (${src.kind.name})');
      // onPlaybackCompleted fires via onPlayerComplete listener
    } catch (e) {
      print('🔥 [Hype] Player error for $id: $e');
      _doTtsFallback(_lib?.sound(id)?.text ?? _getDisplayText(id));
    }
  }

  void _doTtsFallback(String text) {
    if (onTtsFallback != null) {
      onTtsFallback!.call(text);
    } else {
      onPlaybackCompleted?.call();
    }
  }

  void playStartOfMatchHype() {
    _prepareHype(['first_point_of_match']);
    playHype();
  }

  void handleUndo() {
    if (_historyStack.isEmpty) return;
    final snapshot = _historyStack.removeLast();
    currentStreakTeam.value = snapshot.currentStreakTeam ?? '';
    streakCount.value = snapshot.streakCount;
    _lastOpponentStreak = snapshot.lastOpponentStreak;
    _maxDeficitTeamA = snapshot.maxDeficitTeamA;
    _maxDeficitTeamB = snapshot.maxDeficitTeamB;
    _comebackPendingA = snapshot.comebackPendingA;
    _comebackPendingB = snapshot.comebackPendingB;
    // Restore global play counts (copy so future mutations don't reach back
    // into the snapshot).
    _playCounts
      ..clear()
      ..addAll(snapshot.playCounts);
    _pendingHypeId = null;
  }

  void resetState() {
    currentStreakTeam.value = '';
    streakCount.value = 0;
    _lastOpponentStreak = 0;
    _maxDeficitTeamA = 0;
    _maxDeficitTeamB = 0;
    _comebackPendingA = false;
    _comebackPendingB = false;
    _playCounts.clear();
    _historyStack.clear();
    _pendingHypeId = null;
  }

  @override
  void onClose() {
    _audioPlayer.dispose();
    super.onClose();
  }
}
