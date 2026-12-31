// Test double for the SDK's control handshake. No prompts, tools or network.
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

int main(void) {
  const char *key = getenv("ANTHROPIC_API_KEY");
  if (!key || strcmp(key, "offline-test-only") != 0) return 2;
  const char *pattern = "\"request_id\":\"";
  char *line = NULL;
  size_t length = 0;
  while (getline(&line, &length, stdin) != -1) {
    char *id = strstr(line, pattern);
    if (!id || !strstr(line, "\"control_request\"")) return 3;
    id += strlen(pattern);
    char *end = strchr(id, '"');
    if (!end || end == id || end - id > 64) return 4;
    *end = '\0';
    if (strspn(id, "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-") != strlen(id)) return 5;
    printf("{\"type\":\"control_response\",\"response\":{\"subtype\":\"success\","
           "\"request_id\":\"%s\",\"response\":{\"account\":{\"apiProvider\":\"firstParty\","
           "\"apiKeySource\":\"ANTHROPIC_API_KEY\"},\"models\":[],\"commands\":[],\"agents\":[],"
           "\"output_style\":\"default\",\"available_output_styles\":[]}}}\n", id);
    fflush(stdout);
  }
  free(line);
  return 0;
}
