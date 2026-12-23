import { useEffect, useMemo, useState } from 'react';
import { Dumbbell, Plus, Search } from 'lucide-react';
import { Button, Empty, Thumb } from './ui';
import { MUSCLE_LABELS } from './muscle-distribution';
import './exercise-library-layout.css';

const ALL = 'all';
const GROUPS = [
  { id: ALL, label: '全部', muscles: Object.keys(MUSCLE_LABELS) },
  { id: '胸', label: '胸部', muscles: ['chest'] },
  { id: '背', label: '背部', muscles: ['lats', 'upper_back', 'traps', 'lower_back'] },
  { id: '腿', label: '臀腿', muscles: ['glutes', 'quads', 'hamstrings', 'adductors', 'hip_flexors', 'calves'] },
  { id: '肩', label: '肩部', muscles: ['front_delts', 'side_delts', 'rear_delts'] },
  { id: '臂', label: '手臂', muscles: ['biceps', 'triceps', 'forearms'] },
  { id: '核心', label: '核心', muscles: ['abs', 'obliques'] },
  { id: '有氧', label: '有氧', muscles: [] },
  { id: '拉伸', label: '拉伸', muscles: [] },
  { id: '颈部', label: '颈部', muscles: [] },
  { id: '全身', label: '全身', muscles: [] },
];
const EQUIPMENT_ORDER = ['哑铃', '杠铃', '器械', '绳索', '自重', '壶铃', '有氧器械', '其他', '未分类'];
const broad = exercise => exercise.muscle || '其他';
const gear = exercise => exercise.equipment || '未分类';
const normalize = value => String(value ?? '').normalize('NFKC').trim().toLowerCase();
const muscleIds = exercise => [...(exercise.primary_muscles || []), ...(exercise.secondary_muscles || [])];

export function exerciseLibraryGroups(exercises) {
  const known = new Set(GROUPS.map(group => group.id));
  const extra = [...new Set(exercises.map(broad))].filter(id => !known.has(id))
    .sort((a, b) => a.localeCompare(b, 'zh-CN')).map(id => ({ id, label: id, muscles: [] }));
  return [...GROUPS, ...extra];
}

export function exerciseLibraryEquipment(exercises) {
  const types = [...new Set(exercises.map(gear))];
  return [
    ...EQUIPMENT_ORDER.filter(type => types.includes(type)),
    ...types.filter(type => !EQUIPMENT_ORDER.includes(type)).sort((a, b) => a.localeCompare(b, 'zh-CN'))
  ];
}

export function filterExerciseLibrary(exercises, { query = '', group = ALL, fine = '', equipment = ALL } = {}) {
  const term = normalize(query);
  return exercises.filter(exercise => {
    // Broad filtering retains the catalog's classification; specific muscles also
    // retrieve exercises classified elsewhere when the muscle assists that movement.
    if (fine ? !muscleIds(exercise).includes(fine) : group !== ALL && broad(exercise) !== group) return false;
    if (equipment !== ALL && gear(exercise) !== equipment) return false;
    if (!term) return true;
    return [exercise.name, exercise.alias, broad(exercise), gear(exercise), ...muscleIds(exercise).map(id => MUSCLE_LABELS[id])]
      .some(value => normalize(value).includes(term));
  });
}

export function ExerciseLibraryLayout({ exercises = [], onSelect, onAdd, readOnly = false, focusName }) {
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState(ALL);
  const [fine, setFine] = useState('');
  const [equipment, setEquipment] = useState(ALL);
  const [limit,setLimit] = useState(60);
  const groups = useMemo(() => exerciseLibraryGroups(exercises), [exercises]);
  const selectedGroup = groups.find(item => item.id === group) || groups[0];
  const available = useMemo(() => exerciseLibraryEquipment(exercises), [exercises]);
  const results = useMemo(() => filterExerciseLibrary(exercises, { query, group, fine, equipment }),
    [exercises, query, group, fine, equipment]);

  useEffect(() => {setLimit(60);}, [query,group,fine,equipment]);

  useEffect(() => {
    if (focusName) {
      setQuery(focusName);
      setGroup(ALL);
      setFine('');
      setEquipment(ALL);
    }
  }, [focusName]);

  function chooseGroup(next) {
    setGroup(next);
    setFine('');
  }
  function reset() {
    setQuery('');
    setGroup(ALL);
    setFine('');
    setEquipment(ALL);
  }

  return <section className="exercise-browser" aria-label="动作库筛选">
    <div className="exercise-browser__toolbar">
      <label className="input-box exercise-browser__search">
        <Search size={18} aria-hidden="true"/>
        <input type="search" placeholder="搜索动作、肌群或器械" aria-label="搜索动作"
          value={query} onChange={event => setQuery(event.target.value)}/>
      </label>
      {!readOnly && <Button icon={Plus} onClick={onAdd}>新增动作</Button>}
    </div>

    <div className="exercise-browser__layout">
      <nav className="exercise-browser__groups" aria-label="训练部位">
        {groups.map(item => <button key={item.id} type="button" aria-pressed={group === item.id}
          onClick={() => chooseGroup(item.id)}>{item.label}</button>)}
      </nav>

      <div className="exercise-browser__content">
        <div className="exercise-browser__filters">
          <div className="exercise-browser__count">
            <h2>{selectedGroup.label}动作</h2>
            <small aria-live="polite">{results.length} 项</small>
            {(query || group !== ALL || fine || equipment !== ALL) &&
              <button type="button" className="link-btn" onClick={reset}>重置</button>}
          </div>
          <div className="exercise-browser__filter-row">
            <span className="exercise-browser__filter-label">器械</span>
            <div className="exercise-browser__chips exercise-browser__equipment" role="group" aria-label="器械筛选">
              {[ALL, ...available].map(type => <button key={type} type="button"
                aria-pressed={equipment === type} onClick={() => setEquipment(type)}>
                {type === ALL ? '不限' : type}
              </button>)}
            </div>
          </div>
          {selectedGroup.muscles.length > 0 && <div className="exercise-browser__filter-row">
            <span className="exercise-browser__filter-label">肌群</span>
            <div className="exercise-browser__chips exercise-browser__muscles" role="group" aria-label="细分肌群（含主要和辅助参与）">
              <button type="button" aria-pressed={!fine} onClick={() => setFine('')}>不限</button>
              {selectedGroup.muscles.map(id => <button type="button" key={id}
                aria-label={MUSCLE_LABELS[id]} title={MUSCLE_LABELS[id]}
                aria-pressed={fine === id} onClick={() => setFine(id)}>{MUSCLE_LABELS[id]}</button>)}
            </div>
          </div>}
          {fine && <small className="exercise-browser__filter-note">包含主要及辅助参与</small>}
        </div>

        {results.length ? <div className="exercise-browser__grid">
          {results.slice(0,limit).map(exercise => <button type="button" className="exercise-browser__item"
            key={exercise.id ?? exercise.name} onClick={() => onSelect(exercise)}
            aria-label={'查看' + exercise.name}>
            <div className="exercise-browser__picture">
              <Thumb src={exercise.image} icon={Dumbbell}/>{!exercise.image && <small className="exercise-browser__missing-image">配图待补</small>}
            </div>
            <div className="exercise-browser__caption">
              <b>{exercise.name}</b>
              <small>{broad(exercise)} · {gear(exercise)}</small>
            </div>
          </button>)}
        </div> : <Empty icon={Search} title="没有匹配的动作" note="换个关键词或筛选条件。"
          action={<Button kind="secondary" onClick={reset}>清空筛选</Button>}/>}
        {results.length > limit && <div className="exercise-browser__more"><Button kind="secondary" onClick={() => setLimit(n=>n+60)}>加载更多（{limit}/{results.length}）</Button></div>}
        <p className="hint exercise-browser__credit">参考动作数据：Free Exercise DB（Unlicense）；原有配图保留，新配图独立生成。</p>
      </div>
    </div>
  </section>;
}
