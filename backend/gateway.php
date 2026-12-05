<?php

// Loopback transport for API-key mode. Only the two SDK inference endpoints
// are forwarded by the browser worker. The CLI builds the actual model request.
require __DIR__.'/vendor/autoload.php';
use Symfony\Component\Process\Process;

$path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
$routes = [
    '/openai/v1/responses' => 'openai',
    '/anthropic/v1/messages' => 'anthropic',
    '/anthropic/v1/messages/count_tokens' => 'count_tokens',
];
if ($_SERVER['REQUEST_METHOD'] !== 'POST' || !isset($routes[$path])) {
    http_response_code(404);
    exit;
}
$headers = array_change_key_case(getallheaders());
$body = file_get_contents('php://input');
$packet = [
    'target' => $routes[$path],
    'body' => base64_encode($body),
    'headers' => array_intersect_key($headers, array_flip([
        'authorization', 'x-api-key', 'anthropic-version', 'anthropic-beta', 'content-encoding',
    ])),
];
try {
    $result = (new Process(['/run/kw/bin/kodama-api'], input: json_encode($packet), timeout: 210))->mustRun();
    $response = json_decode($result->getOutput(), true, flags: JSON_THROW_ON_ERROR);
    http_response_code($response['status']);
    header('Content-Type: '.$response['type']);
    echo $response['body'];
} catch (Throwable) {
    http_response_code(502);
    echo '{"error":{"message":"The browser could not reach the AI provider."}}';
}
