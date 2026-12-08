import { DUNGEON_STAGES, DUNGEONS, placeToArea } from './places.js';

describe('placeToArea', () => {
  it('필드는 0단계, 종류 모름은 1단계, 던전은 2~5단계', () => {
    expect(placeToArea('필드|0')).toEqual({ area: 'field', stage: 0 });
    expect(placeToArea('종류 모름|1')).toEqual({ area: 'unknown', stage: 1 });
    expect(placeToArea('숲|3')).toEqual({ area: 'forest', stage: 3 });
    expect(placeToArea('바위산|2')).toEqual({ area: 'mountain', stage: 2 });
    expect(placeToArea('광산|4')).toEqual({ area: 'mine', stage: 4 });
    expect(placeToArea('네더|5')).toEqual({ area: 'nether', stage: 5 });
  });

  it('API가 정하지 않은 모양은 null', () => {
    ['필드|3', '종류 모름|0', '숲|1', '숲|6', '숲|0', '용암|3', '숲', '숲|', '숲|3a', ''].forEach(
      (place) => {
        expect(placeToArea(place)).toBeNull();
      },
    );
  });

  it('던전 순서와 단계는 기준 구현(KINDS·STAGES)과 같다', () => {
    expect(DUNGEONS.map(({ name }) => name)).toEqual(['숲', '바위산', '광산', '네더']);
    expect(DUNGEON_STAGES).toEqual([2, 3, 4, 5]);
  });
});
