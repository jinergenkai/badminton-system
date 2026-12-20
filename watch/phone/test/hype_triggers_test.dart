import 'dart:math';

import 'package:flutter_test/flutter_test.dart';
import 'package:voice_counter/features/hype_voice/services/hype_voice_controller.dart';

void main() {
  test('deuce: tied at 20-all and later only', () {
    expect(HypeVoiceController.isDeuce(20, 20), isTrue);
    expect(HypeVoiceController.isDeuce(29, 29), isTrue);
    expect(HypeVoiceController.isDeuce(19, 19), isFalse);
    expect(HypeVoiceController.isDeuce(21, 20), isFalse);
  });

  test('set point: the leader is one point from the set', () {
    expect(HypeVoiceController.isSetPoint(20, 18), isTrue);
    expect(HypeVoiceController.isSetPoint(17, 20), isTrue);
    expect(HypeVoiceController.isSetPoint(22, 21), isTrue);
    expect(HypeVoiceController.isSetPoint(29, 28), isTrue);
    expect(HypeVoiceController.isSetPoint(20, 20), isFalse); // that is deuce
    expect(HypeVoiceController.isSetPoint(19, 10), isFalse);
    expect(HypeVoiceController.isSetPoint(21, 18), isFalse); // set already won
  });

  test('score situations: far behind, far ahead, level', () {
    expect(HypeVoiceController.isTrailing(6, 10, 'A'), isTrue);
    expect(HypeVoiceController.isTrailing(7, 10, 'A'), isFalse);
    expect(HypeVoiceController.isTrailing(6, 10, 'B'), isFalse); // B is the one ahead
    expect(HypeVoiceController.isBigLead(10, 5, 'A'), isTrue);
    expect(HypeVoiceController.isBigLead(10, 6, 'A'), isFalse);
    expect(HypeVoiceController.isBigLead(10, 5, 'B'), isFalse);
    expect(HypeVoiceController.isLevel(5, 5), isTrue);
    expect(HypeVoiceController.isLevel(19, 19), isTrue);
    expect(HypeVoiceController.isLevel(4, 4), isFalse);
    expect(HypeVoiceController.isLevel(20, 20), isFalse); // that is deuce
  });

  test('two takes of one line share its turn and alternate', () {
    const text = {'a': 'Cay thế nhờ!', 'a_2': 'Cay thế nhờ', 'b': 'Nínnn!', 'c': 'Thế mà lại hay!'};
    final counts = <String, int>{};
    final rng = Random(1);
    final played = [
      for (var i = 0; i < 60; i++)
        HypeVoiceController.pickLeastPlayed(text.keys.toList(), (id) => text[id]!, counts, rng),
    ];
    int n(String id) => played.where((p) => p == id).length;
    expect([n('a') + n('a_2'), n('b'), n('c')], [20, 20, 20]);
    expect([n('a'), n('a_2')], [10, 10]);
  });
}
