"""Structured aerobic records and conservative, sourced net-energy estimates."""
import json
from pathlib import Path

from fastapi import HTTPException

CONFIG = json.loads((Path(__file__).resolve().parents[1] / "data" / "cardio-metrics.json").read_text(encoding="utf-8-sig"))
GROUPS = {name: group for group, names in CONFIG["groups"].items() for name in names}


def cardio_group(name, muscle):
    return GROUPS.get(name) if muscle == "有氧" else None


def walking_name(name, muscle=None):
    return cardio_group(name, muscle) == "treadmill" and name != "跑步机跑步"


def walking_net_kcal(speed_kmh, incline_percent, minutes, weight_kg):
    """ACSM Guidelines 11e Ch.6: walking 50–100m/min (3–6km/h).
    Net VO2 = 0.1*v + 1.8*v*grade; 5kcal/L oxygen. Steady walking;
    product restricts grade conservatively to 0–15%.
    Validation: https://doi.org/10.1152/japplphysiol.00504.2017
    """
    if any(type(v) not in (float, int) for v in (speed_kmh, incline_percent, minutes, weight_kg)):
        return None
    if not (3 <= speed_kmh <= 6 and 0 <= incline_percent <= 15
            and 1 <= minutes <= 600 and 20 <= weight_kg <= 500):
        return None
    speed_m_min = speed_kmh * 1000 / 60
    return (0.1 * speed_m_min + 1.8 * speed_m_min * incline_percent / 100) * weight_kg * minutes / 200


def valid_metrics_shape(value):
    if value is None:
        return True
    if not isinstance(value, dict) or len(value) > len(CONFIG["fields"])+1:
        return False
    for key,val in value.items():
        if key == "effort_level":
            if val not in ("moderate","vigorous",None):
                return False
            continue
        if key not in CONFIG["fields"]:
            return False
        _,_,lo,hi,step=CONFIG["fields"][key]
        if val is not None and (type(val) not in (int,float) or not lo<=val<=hi or step==1 and val%1):
            return False
    return True


def parameters(item, exercise):
    """Return optional metric dictionary; None means legacy unstructured entry."""
    supplied=item.get("cardioMetrics")
    grade,speed=item.get("inclinePercent"),item.get("speedKmh")
    if supplied is None and grade is None and speed is None:
        return None
    group=cardio_group(exercise["name"],exercise["muscle"])
    if not group or (item.get("name",exercise["name"]) or "").strip()!=exercise["name"]:
        raise HTTPException(422,"有氧结构化参数必须使用受支持的完整动作名称")
    if not valid_metrics_shape(supplied):
        raise HTTPException(422,"有氧参数无效，请检查单位及范围")
    result={k:v for k,v in (supplied or {}).items() if v is not None}
    if grade is not None or speed is not None:
        if group!="treadmill":
            raise HTTPException(422,"旧坡度/速度字段仅适用于跑步机；其他有氧使用 cardioMetrics")
        for key,val in (("incline_percent",grade),("speed_kmh",speed)):
            if val is not None:
                if key in result and result[key]!=val:
                    raise HTTPException(422,"新旧参数冲突")
                result[key]=val
    allowed=set(CONFIG["commonFields"]+CONFIG["groupFields"][group])
    if not set(result)<=allowed or not valid_metrics_shape(result):
        raise HTTPException(422,"该有氧动作不支持所填参数")
    if group=="treadmill" and result.get("speed_kmh",0)>30:
        raise HTTPException(422,"跑步机速度不得超过30 km/h")
    sets=item.get("sets") or []
    if len(sets)!=1 or sets[0].get("warmup") or sets[0].get("weight",0)!=0 or sets[0].get("reps",1)!=1:
        raise HTTPException(422,"每段有氧参数对应一条非热身记录，weight=0/reps=1；请分段记录")
    duration=item.get("durationMinutes")
    if duration is not None and (type(duration) not in (int,float) or not 1<=duration<=600):
        raise HTTPException(422,"有氧时长应在1至600分钟")
    if duration is not None and result.get("active_minutes",0)+result.get("rest_minutes",0)>duration+0.01:
        raise HTTPException(422,"有效时长及休息时长之和不能超过总时长")
    return result


def estimate(exercise,metrics,minutes,weight):
    """Return (net kcal, source). Keep explicit fallback distinct from fitted formulas.
    ACSM metabolic equations: https://cdn.lifehacker.ru/wp-content/uploads/2023/04/9780781769037_1683122096.pdf#page=182
    2024 Adult Compendium https://pacompendium.com/conditioning-exercise/
    https://pacompendium.com/bicycling/ ; scientific update DOI:10.1016/j.jshs.2023.10.010.
    """
    if metrics is None:
        return None,None
    if not (type(minutes) in (int,float) and 1<=minutes<=600 and type(weight) in (int,float) and 20<=weight<=500):
        return None,"legacy_met"
    name=exercise["name"];group=cardio_group(name,exercise["muscle"])
    speed=metrics.get("speed_kmh");grade=metrics.get("incline_percent");power=metrics.get("power_watts")
    source="legacy_met";met=None;net=None
    if group=="treadmill":
        if name=="跑步机跑步" and speed is not None and grade is not None and 8.04<speed<=20 and 0<=grade<=15:
            v=speed*1000/60
            net=(0.2*v+0.9*v*grade/100)*weight*minutes/200
            source="acsm_run"
        elif name!="跑步机跑步":
            net=walking_net_kcal(speed,grade,minutes,weight)
            if net is not None: source="acsm_walk"
    elif group=="run":
        # Outdoor running: Compendium speed bands only; no inferred grade or stored distance.
        # https://pacompendium.com/running/
        pace=metrics.get("pace_sec_per_km")
        distance=metrics.get("distance_km")
        mph=(3600/pace if pace else distance*60/minutes if distance else 0)/1.609344
        if name=="跑步" and mph:
            bands=[(4,4.2,6.5,"12028"),(4.3,4.8,7.8,"12029"),(5,5.2,8.5,"12030"),
                   (5.5,5.8,9,"12045"),(6,6.3,9.3,"12050"),(6.7,6.7,10.5,"12060"),
                   (7,7,11,"12070"),(7.5,7.5,11.8,"12080"),(8,8,12,"12090"),
                   (8.6,8.6,12.5,"12100"),(9,9,13,"12110"),(9.3,9.6,14.8,"12115"),
                   (10,10,14.8,"12120"),(11,11,16.8,"12130")]
            for low,high,value,code in bands:
                if low<=round(mph,1)<=high:
                    met,source=value,"compendium:"+code
                    break
    elif group=="bike" and name in ("单车","卧式单车") and power is not None:
        cadence=metrics.get("cadence_rpm")
        if name=="单车" and 50<=power<=200 and cadence is not None and 50<=cadence<=60:
            # ACSM leg cycle: 50–200W, 50–60rpm; subtract rest, retain unloaded pedaling.
            net=(3.5*weight+1.8*6*power)*minutes/200
            source="acsm_cycle"
        else:
            # Published stationary-bike watt bands, without pretending resistance settings are watts.
            bands=[(25,30,3.5,"01210"),(50,50,4,"01214"),(60,60,5,"01216"),
                   (70,80,5.8,"01218"),(90,100,6,"01220"),(101,125,6.8,"01224"),
                   (126,150,8,"01228"),(151,199,10.3,"01232"),(200,229,10.8,"01236"),
                   (230,250,12.5,"01240"),(270,305,13.8,"01244"),(326,2000,16.3,"01248")]
            for low,high,value,code in bands:
                if low<=power<=high:
                    met,source=value,"compendium:"+code
                    break
    elif group=="stairs" and name in ("爬楼机","爬楼机（阶梯）"):
        met,source=9.3,"compendium:02065"
    elif group=="elliptical":
        if metrics.get("effort_level")=="moderate": met,source=5.0,"compendium:02048"
        elif metrics.get("effort_level")=="vigorous": met,source=9.0,"compendium:02049"
    elif group=="row" and name=="划船机" and power is not None:
        if power<100: met,source=5.0,"compendium:02071"
        elif power<150: met,source=7.5,"compendium:02072"
        elif power<200: met,source=11.0,"compendium:02073"
        else: met,source=14.0,"compendium:02074"
    if net is None:
        met=met if met is not None else (exercise.get("met") or 5)
        # Preserve legacy time allocation; no estimated effort or device resistance assumed.
        net=max(met-1,0)*3.5*weight*minutes/200
    return net,source
