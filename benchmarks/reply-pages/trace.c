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

static const char *variants[] = {"first", "two", "lazy", "pair"};
static const char *shapes[] = {"short","older","wide","split","dialogue","pending","tied","empty"};
static int step;

static sqlite3_stmt *lookup(sqlite3 *db, int variant, const char *id) {
    const char *conditions[] = {
        "state<>?2 AND delivery_state<>?3",
        "rowid NOT IN (SELECT rowid FROM chat_turns WHERE session_id=?1 AND state='completed' ORDER BY updated_at DESC LIMIT 2) AND state<>?2 AND delivery_state<>?3",
        "CASE WHEN rowid=(SELECT rowid FROM chat_turns WHERE session_id=?1 AND state='completed' ORDER BY updated_at DESC LIMIT 1) THEN 0 ELSE state<>?2 AND delivery_state<>?3 END",
        "CASE WHEN rowid IN (SELECT rowid FROM chat_turns WHERE session_id=?1 AND state='completed' ORDER BY updated_at DESC LIMIT 2) THEN 0 ELSE state<>?2 AND delivery_state<>?3 END"
    };
    char sql[512];
    int size = snprintf(sql, sizeof(sql), "SELECT assistant_message_id FROM chat_turns WHERE session_id=?1 AND assistant_message_id=?4 AND %s", conditions[variant]);
    assert(size>0 && (size_t)size<sizeof(sql));
    sqlite3_stmt *s = prepare(db, sql);
    ok(db, sqlite3_bind_text(s, 1, "chat", -1, SQLITE_STATIC));
    ok(db, sqlite3_bind_text(s, 2, "completed", -1, SQLITE_STATIC));
    ok(db, sqlite3_bind_text(s, 3, "accepted", -1, SQLITE_STATIC));
    ok(db, sqlite3_bind_text(s, 4, id, -1, SQLITE_STATIC));
    return s;
}

static void probe(sqlite3 *db, int v, const char *id, int expected, const char *shape, int j) {
    sqlite3_stmt *s = lookup(db, v, id);
    run(db, "BEGIN");
    pager(db, SQLITE_DBSTATUS_CACHE_MISS);
    pager(db, SQLITE_DBSTATUS_CACHE_HIT);
    double start = clock_ms();
    int rc, rows = 0;
    while ((rc = sqlite3_step(s)) == SQLITE_ROW) {
        assert(strcmp((const char *)sqlite3_column_text(s,0), id) == 0);
        rows++;
    }
    double ms = clock_ms() - start;
    if (rc != SQLITE_DONE) ok(db,rc);
    int misses = pager(db, SQLITE_DBSTATUS_CACHE_MISS);
    int hits = pager(db, SQLITE_DBSTATUS_CACHE_HIT);
    assert(rows == expected);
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
    printf("::orx:: {\"step\":%d,\"m\":{\"%s_%s_%s_ms\":%.6f}}\n",++step,shape,id,variants[v],ms);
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

static sqlite3 *fixture(const char *schema, int shape, int small) {
    sqlite3 *db = NULL;
    ok(db,sqlite3_open_v2("isolated.db", &db, SQLITE_OPEN_READWRITE|SQLITE_OPEN_CREATE,NULL));
    run(db,"PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA fullfsync=ON; PRAGMA foreign_keys=ON;"
           "CREATE TABLE chat_sessions(id TEXT PRIMARY KEY); INSERT INTO chat_sessions VALUES('chat');");
    run(db,schema);
    int turns = shape == 0 ? 1 : shape == 4 ? (small?32:4096) : 16;
    int total = small ? 131072 : 62401731;
    run(db,"BEGIN IMMEDIATE");
    for (int i=0;i<turns;i++) {
        int bytes = 26;
        if (shape == 3) bytes = total/turns + (i < total%turns);
        else if (shape == 4) bytes = 256;
        else if (i == turns-1 && shape > 0 && shape <= 2) bytes = total;
        insert(db,i,bytes,i==turns-1?"prior":NULL,"completed","accepted");
    }
    insert(db,turns,64,"latest",shape==1?"completed":"running","accepted");
    if (shape == 5 || shape == 7) {
        insert(db,turns+1,64,"prior","failed","pending");
        insert(db,turns+2,64,"prior","running","pending");
        insert(db,turns+3,64,"prior","completed","pending");
    }
    if (shape == 6) run(db,"UPDATE chat_turns SET updated_at=1");
    if (shape == 7) run(db,"UPDATE chat_turns SET state='failed',delivery_state='accepted' WHERE state='completed'");
    run(db,"COMMIT; PRAGMA wal_checkpoint(TRUNCATE)");
    return db;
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
    int rounds=small?2:16;
    printf("::orx:: {\"phase\":\"trace\",\"step\":0,\"of\":%d,\"unit\":\"queries\"}\n",rounds*4*8*2);
    for (int k=0;k<8;k++) {
        sqlite3 *db=fixture(schema,k,small);
        for (int j=-1;j<rounds;j++) for (int t=0;t<2;t++) {
            int prior=(j+1+t)%2;
            const char *id=prior?"prior":"latest";
            int expected=prior && (k==5 || k==7) ? 2 : 0;
            for (int i=0;i<4;i++) {
                const int order[] = {0,1,3,2};
                int v=(j+1+order[i])%4;
                probe(db,v,id,expected,shapes[k],j);
            }
        }
        run(db,"UPDATE chat_turns SET state='completed' WHERE assistant_message_id='latest'");
        for (int v=0;v<4;v++) {
            probe(db,v,"prior",k==5 || k==7?2:0,shapes[k],-1);
            probe(db,v,"latest",0,shapes[k],-1);
            probe(db,v,"missing",0,shapes[k],-1);
        }
        ok(db,sqlite3_close(db));
        assert(remove("isolated.db")==0);
    }
    printf("LAZY_VERIFIED %d\n",step);
}
