// Offline ACP stdio fixture. Deliberately has no agentInfo, model list or restore capability.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

int main(int argc, char **argv) {
  const char *mode = argc > 1 ? argv[1] : "";
  if (getenv("DSH_ACP_SENTINEL") || getenv("ANTHROPIC_API_KEY") || getenv("OPENAI_API_KEY")) return 2;
  char *line = NULL, code[37] = "empty";
  size_t cap = 0;
  long pending = -1;
  int ignore_cancel = 0;
  while (getline(&line, &cap, stdin) != -1) {
    char *id = strstr(line, "\"id\":");
    long key = id ? strtol(id + 5, NULL, 10) : 0;
    const char *result = "{}";
    if (strstr(line, "\"session/new\"") && !strcmp(mode, "--init-only")) return 6;
    if (strstr(line, "\"initialize\"") && !strcmp(mode, "--bad-version"))
      result = "{\"protocolVersion\":0,\"agentCapabilities\":{},\"authMethods\":[]}";
    else if (strstr(line, "\"initialize\"")) result = "{\"protocolVersion\":1,\"agentCapabilities\":{},\"authMethods\":[]}";
    else if (strstr(line, "\"session/new\"")) result = "{\"sessionId\":\"offline\"}";
    else if (strstr(line, "\"session/cancel\"")) {
      if (pending < 0) return 3;
      if (ignore_cancel) continue;
      key = pending;
      pending = -1;
      result = "{\"stopReason\":\"cancelled\"}";
    } else if (strstr(line, "\"session/prompt\"")) {
      if (strstr(line, "wait-for-stop")) {
        ignore_cancel = strstr(line, "ignore-cancel") != NULL;
        pending = key;
        continue;
      }
      if (strstr(line, "other-session")) {
        puts("{\"jsonrpc\":\"2.0\",\"method\":\"session/update\",\"params\":{\"sessionId\":\"another\",\"update\":{\"sessionUpdate\":\"agent_message_chunk\",\"content\":{\"type\":\"text\",\"text\":\"unrelated\"}}}}");
        fflush(stdout);
        continue;
      }
      const char *value = strstr(line, "Code: ");
      if (value) { strncpy(code, value + 6, 36); code[36] = 0; }
      const char *answer = value ? "OK" : code;
      char pair[74];
      const char *role = strstr(line, "Role marker "), *work = strstr(line, "Work marker ");
      if (role && work && strcmp(mode, "--no-profile")) {
        snprintf(pair, sizeof(pair), "%.36s %.36s", work + 12, role + 12);
        answer = pair;
      }
      const char *file = strstr(line, "read-check ");
      if (file) {
        char path[1024];
        if (sscanf(file + 11, "%1023[^\"]", path) != 1) return 4;
        FILE *f = fopen(path, "r");
        answer = f ? "readable" : "blocked";
        if (f) fclose(f);
      }
      printf("{\"jsonrpc\":\"2.0\",\"method\":\"session/update\",\"params\":{\"sessionId\":\"offline\",\"update\":{\"sessionUpdate\":\"agent_message_chunk\",\"content\":{\"type\":\"text\",\"text\":\"%s\"}}}}\n", answer);
      result = "{\"stopReason\":\"end_turn\"}";
    } else if (strstr(line,"session/delete")) return 5;
    else continue;
    printf("{\"jsonrpc\":\"2.0\",\"id\":%ld,\"result\":%s}\n",key,result);
    fflush(stdout);
  }
  free(line);
  return 0;
}
