#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <sqlite3.h>

static double clock_ms(void) {
    struct timespec t;
    assert(clock_gettime(CLOCK_MONOTONIC, &t) == 0);
    return t.tv_sec * 1000.0 + t.tv_nsec / 1e6;
}

static void ok(sqlite3 *db, int rc) {
    if (rc != SQLITE_OK) {
        fprintf(stderr, "%d %s\n", rc, sqlite3_errmsg(db));
        exit(1);
    }
}

static void run(sqlite3 *db, const char *sql) {
    ok(db, sqlite3_exec(db, sql, NULL, NULL, NULL));
}

static sqlite3_stmt *prepare(sqlite3 *db, const char *sql) {
    sqlite3_stmt *s;
    ok(db, sqlite3_prepare_v2(db, sql, -1, &s, NULL));
    return s;
}

static int pager(sqlite3 *db, int event) {
    int count, peak;
    ok(db, sqlite3_db_status(db, event, &count, &peak, 1));
    return count;
}

static const char *variants[] = {"bulk", "first", "exclude", "partial", "cover", "partial_first", "cover_first"};
static const int database[] = {0,0,0,1,2,1,2};
static const char *paths[] = {"plain.db","partial.db","cover.db"};
static const char *shapes[] = {"short","thin","wide","split","dialogue","pending"};
static int step;

static sqlite3_stmt *lookup(sqlite3 *db, int variant, const char *id) {
    char sql[512];
    int first = variant == 1 || variant >= 5;
    snprintf(sql, sizeof(sql), "SELECT assistant_message_id FROM chat_turns WHERE session_id=?1 %s %s AND state<>?2 AND delivery_state<>?3",
        first ? "AND assistant_message_id=?4" : "",
        variant == 2 ? "AND rowid NOT IN (SELECT rowid FROM chat_turns WHERE session_id=?1 AND state='completed')" : "");
    sqlite3_stmt *s = prepare(db, sql);
    ok(db, sqlite3_bind_text(s, 1, "chat", -1, SQLITE_STATIC));
    ok(db, sqlite3_bind_text(s, 2, "completed", -1, SQLITE_STATIC));
    ok(db, sqlite3_bind_text(s, 3, "accepted", -1, SQLITE_STATIC));
    if (first) ok(db, sqlite3_bind_text(s, 4, id, -1, SQLITE_STATIC));
    return s;
}

static void probe(sqlite3 *db, int v, const char *id, int pending, const char *shape, int j) {
    sqlite3_stmt *s = lookup(db, v, id);
    run(db, "BEGIN");
    pager(db, SQLITE_DBSTATUS_CACHE_MISS);
    pager(db, SQLITE_DBSTATUS_CACHE_HIT);
    double start = clock_ms();
    int rc, rows = 0;
    while ((rc = sqlite3_step(s)) == SQLITE_ROW) {
        assert(strcmp((const char *)sqlite3_column_text(s,0), "pending") == 0);
        rows++;
    }
    double ms = clock_ms() - start;
    if (rc != SQLITE_DONE) ok(db,rc);
    int misses = pager(db, SQLITE_DBSTATUS_CACHE_MISS);
    int hits = pager(db, SQLITE_DBSTATUS_CACHE_HIT);
    int filtered = v == 1 || v >= 5;
    assert(rows == (pending && (!filtered || strcmp(id,"pending") == 0)));
    sqlite3_int64 visits = 0, n;
    for (int i = 0; !sqlite3_stmt_scanstatus(s,i,SQLITE_SCANSTAT_NVISIT,&n); i++) {
        const char *plan;
        assert(!sqlite3_stmt_scanstatus(s,i,SQLITE_SCANSTAT_EXPLAIN,&plan));
        if (j == 0) printf("PLAN %s %s %s %s\n", shape, variants[v], id, plan);
        visits += n;
    }
    int vm = sqlite3_stmt_status(s,SQLITE_STMTSTATUS_VM_STEP,0);
    ok(db, sqlite3_finalize(s));
    run(db, "COMMIT");
    if (j < 0) return;
    printf("READ {\"shape\":\"%s\",\"key\":\"%s\",\"target\":\"%s\",\"j\":%d,\"ms\":%.6f,\"visits\":%lld,\"miss\":%d,\"hit\":%d,\"vm\":%d,\"rows\":%d}\n",
        shape,variants[v],id,j,ms,(long long)visits,misses,hits,vm,rows);
    printf("::orx:: {\"step\":%d,\"m\":{\"%s_%s_%s_pages\":%d,\"%s_%s_%s_ms\":%.6f}}\n",
        ++step,shape,id,variants[v],misses,shape,id,variants[v],ms);
}

static void insert(sqlite3 *db, int i, int bytes, const char *reply, const char *state, const char *delivery) {
    sqlite3_stmt *s = prepare(db,
      "INSERT INTO chat_turns(id,session_id,assistant_message_id,client_turn_id,request_hash,prepared_input,settings_json,state,delivery_state,created_at,updated_at)"
      " VALUES(printf('turn_%036d',?1),'chat',coalesce(?2,printf('msg_%036d',?1)),printf('client_%036d',?1),hex(zeroblob(32)),cast(zeroblob(?3) AS TEXT),jsonb('{}'),?4,?5,?1,?1)");
    ok(db,sqlite3_bind_int(s,1,i));
    if (reply) ok(db,sqlite3_bind_text(s,2,reply,-1,SQLITE_STATIC));
    ok(db,sqlite3_bind_int(s,3,bytes));
    ok(db,sqlite3_bind_text(s,4,state,-1,SQLITE_STATIC));
    ok(db,sqlite3_bind_text(s,5,delivery,-1,SQLITE_STATIC));
    int rc = sqlite3_step(s);
    if (rc != SQLITE_DONE) ok(db,rc);
    ok(db,sqlite3_finalize(s));
}

static sqlite3 *fixture(int index, const char *schema, int shape, int small) {
    sqlite3 *db = NULL;
    ok(db,sqlite3_open_v2(paths[index], &db, SQLITE_OPEN_READWRITE|SQLITE_OPEN_CREATE,NULL));
    run(db,"PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA fullfsync=ON; PRAGMA foreign_keys=ON;"
           "CREATE TABLE chat_sessions(id TEXT PRIMARY KEY); INSERT INTO chat_sessions VALUES('chat');");
    run(db,schema);
    if (index == 1) run(db,"CREATE INDEX pending ON chat_turns(session_id,assistant_message_id) WHERE state<>'completed' AND delivery_state<>'accepted'");
    if (index == 2) run(db,"CREATE INDEX confirmation ON chat_turns(session_id,assistant_message_id,state,delivery_state)");
    int turns = shape == 0 ? 1 : shape == 4 ? (small?32:4096) : 16;
    int total = small ? 131072 : 62401731;
    run(db,"BEGIN IMMEDIATE");
    for (int i=0;i<turns;i++) {
        int bytes = 26;
        if (shape == 3) bytes = total/turns + (i < total%turns);
        else if (shape == 4) bytes = 256;
        else if (i == turns-1 && shape != 0) bytes = shape == 1 ? (small?8192:978115) : total;
        insert(db,i,bytes,i==turns-1?"prior":NULL,"completed","accepted");
    }
    insert(db,turns,64,"latest","completed","accepted");
    if (shape == 5) {
        insert(db,turns+1,64,"pending","failed","pending");
        insert(db,turns+2,64,"pending","completed","pending");
        insert(db,turns+3,64,"accepted","running","accepted");
    }
    run(db,"COMMIT; PRAGMA wal_checkpoint(TRUNCATE)");
    sqlite3_stmt *s=prepare(db,"SELECT coalesce(sum(pgsize),0) FROM dbstat WHERE name IN ('pending','confirmation')");
    assert(sqlite3_step(s)==SQLITE_ROW);
    printf("INDEX %s %s bytes=%d\n",shapes[shape],paths[index],sqlite3_column_int(s,0));
    ok(db,sqlite3_finalize(s));
    return db;
}

static void write_turn(sqlite3 *db, int index, int j, const char *shape) {
    pager(db,SQLITE_DBSTATUS_CACHE_WRITE);
    double start = clock_ms();
    run(db,"BEGIN IMMEDIATE");
    insert(db,10000+j,256,NULL,"running","pending");
    run(db,"COMMIT; BEGIN IMMEDIATE; UPDATE chat_turns SET delivery_state='accepted' WHERE rowid=last_insert_rowid(); COMMIT;"
           "BEGIN IMMEDIATE; UPDATE chat_turns SET state='completed' WHERE rowid=last_insert_rowid(); COMMIT");
    double elapsed = clock_ms()-start;
    assert(sqlite3_changes(db)==1);
    printf("WRITE {\"shape\":\"%s\",\"key\":\"%s\",\"j\":%d,\"ms\":%.6f,\"pages\":%d}\n",
        shape,paths[index],j,elapsed,pager(db,SQLITE_DBSTATUS_CACHE_WRITE));
}

int main(int argc, char **argv) {
    int small=argc==2 && !strcmp(argv[1],"--smoke");
    assert(argc==1 || small);
    setvbuf(stdout,NULL,_IOLBF,0);
    FILE *f=fopen("schema.sql","rb");
    assert(f);
    char schema[8192]={0};
    size_t size=fread(schema,1,sizeof(schema)-1,f);
    assert(size>0 && feof(f));
    fclose(f);
    printf("SQLite %s\n",sqlite3_libversion());
    int rounds=small?2:14;
    printf("::orx:: {\"phase\":\"trace\",\"step\":0,\"of\":%d,\"unit\":\"queries\"}\n",rounds*7*6*2);
    for (int k=0;k<6;k++) {
        sqlite3 *db[3];
        for (int i=0;i<3;i++) db[i]=fixture(i,schema,k,small);
        for (int j=-1;j<rounds;j++) for (int t=0;t<2;t++) {
            const char *id=((j+1+t)%2) ? "latest" : k==5 ? "pending" : "prior";
            for (int i=0;i<7;i++) {
                int v=(j+1+(j%2?6-i:i))%7;
                probe(db[database[v]],v,id,k==5,shapes[k],j);
            }
        }
        for (int j=0;j<rounds;j++) for (int i=0;i<3;i++) {
            int index=(j+(j%2?2-i:i))%3;
            write_turn(db[index],index,j,shapes[k]);
        }
        for (int i=0;i<3;i++) {
            ok(db[i],sqlite3_close(db[i]));
            assert(remove(paths[i])==0);
        }
    }
    printf("PAGES_VERIFIED %d\n",step);
}
