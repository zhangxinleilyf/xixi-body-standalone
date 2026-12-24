"""Explicit administrator-only shared illustration backfill, never uses owner assets."""
from fastapi import HTTPException
from . import api, public_exercise_images as exercises, public_food_images as foods
from .db import connection


def require_admin(conn, owner, lock=False):
    user = conn.execute("SELECT role,active FROM standalone_user WHERE owner_id=%s" +
                        (" FOR SHARE" if lock else ""), (owner,)).fetchone()
    if not user or user["role"] != "admin" or not user["active"]:
        raise HTTPException(403, "Only active administrators can access shared image tools")


def allowed(owner):
    if not owner:
        return False
    with connection() as conn:
        try:
            require_admin(conn, owner)
        except HTTPException:
            return False
    return True


def missing(owner, library, query, offset, limit):
    service = exercises if library == "exercise" else foods
    with connection() as conn:
        require_admin(conn, owner)
        if library == "exercise":
            rows = conn.execute("""SELECT id,name,image_name FROM public_exercise
                                  WHERE archived=0 ORDER BY name,id""").fetchall()
        else:
            rows = [{"id": key, "name":name} for key,name in api.public_food_names().items()]
            rows.sort(key=lambda row: row["name"])
        items = []
        for row in rows:
            if api.food_key(query) not in api.food_key(row["name"]):
                continue
            try:
                raw,_ = service.current(conn,row)
            except HTTPException as error:
                if error.status_code == 422:
                    continue  # Existing oversized static originals are not missing.
                raise
            if raw is None:
                items.append({"id":row["id"],"name":row["name"]})
    return {"library":library,"scope":"public","total":len(items),"items":items[offset:offset+limit],
            "nextOffset":offset+limit if offset+limit<len(items) else None}


def add(owner, library, id, name, image):
    service = exercises if library == "exercise" else foods
    if (library == "exercise" and type(id) is not int) or (library == "food" and type(id) is not str):
        raise HTTPException(422,"Invalid public catalog id")
    with connection() as conn:
        require_admin(conn, owner, True)
        row = (exercises.get_exercise if library=="exercise" else foods.get_food)(conn,id,True)
        if row["name"] != name:
            raise HTTPException(409,"Canonical public id and name must match exactly")
        result={"scope":"public","library":library,"id":id,"name":name,"added":False}
        raw,mime=service.current(conn,row,True)
        if raw is not None:
            return {**result,"reason":"Shared image already exists; unchanged"}
        data,media=exercises.clean_upload(image)
        if library=="food" and media!="image/jpeg":
            raise HTTPException(422,"Shared food images must be still images")
        url=service.publish(conn,row,data,media,exercises.fingerprint(raw,mime),owner)
        return {**result,"added":True,"image":url}
