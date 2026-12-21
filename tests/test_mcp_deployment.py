"""Deployment URL contract for a path-mounted MCP server."""
import os
import unittest
from unittest.mock import patch

from backend import oauth


class McpDeployment(unittest.TestCase):
    def test_nas_subpath(self):
        resource = 'https://nas.example.test:9573/loop-body/mcp/agent'
        with patch.dict(os.environ, {'BODY_MCP_PUBLIC_URL': resource, 'BODY_PUBLIC_MODE': 'true',
                                    'BODY_PUBLIC_ORIGIN': 'https://nas.example.test:9573'}):
            issuer, actual = oauth.endpoints()
            self.assertEqual(issuer, 'https://nas.example.test:9573/loop-body')
            self.assertEqual(actual, resource)
            self.assertEqual(oauth.protected_resource()['authorization_servers'], [issuer])
            self.assertTrue(oauth.authorization_server()['authorization_response_iss_parameter_supported'])
            self.assertEqual(oauth.authorization_server()['token_endpoint'], issuer + '/oauth/token')
            self.assertIn('/.well-known/oauth-protected-resource/loop-body/mcp/agent', oauth.challenge()['WWW-Authenticate'])


if __name__ == '__main__':
    unittest.main()
