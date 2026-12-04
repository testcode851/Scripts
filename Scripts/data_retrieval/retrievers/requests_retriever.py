import logging
import requests
from typing import Dict, Any, List
from data_retrieval.support_functions import unpack_dataset

# Import the custom classes from their respective files
from .retriever_abc import RetrieverABC
from .retriever_registry import retriever_registry

@retriever_registry.register("requests_retriever")
class RequestsRetriever(RetrieverABC):
    """
    A concrete retriever that wraps the Python 'requests' package to perform
    generic HTTP GET requests and return the JSON response.
    """
    @property
    def description(self) -> str:
        return "Performs generic API requests against a specific URL using the requests package and returns the JSON payload."

    @property
    def retrieval_methods(self) -> dict:
        """
        Maps the public action "generic_get" to the private implementation
        method that executes the request.
        """
        return {
            "generic_get": self._execute_get
        }

    def _execute_get(self, url: str, **kwargs) -> dict:
        """
        Executes an HTTP GET request and returns the JSON response.

        This method is designed to be called by the `fetch_data` dispatcher.
        The `config` dictionary from `fetch_data` is unpacked into these arguments.

        Parameters:
        - url (str): The required URL for the GET request.
        - **kwargs: Optional keyword arguments that are passed directly to
                    `requests.get()`. Common arguments include:
                    - params (dict): A dictionary of URL query parameters.
                    - headers (dict): A dictionary of request headers.
                    - timeout (int): The request timeout in seconds.

        Returns:
        - dict: The JSON content of the response.

        Raises:
        - requests.exceptions.HTTPError: For 4xx or 5xx response codes.
        - requests.exceptions.RequestException: For other network-related errors (e.g., DNS failure, timeout).
        - json.JSONDecodeError: If the response body is not valid JSON.
        """
        try:
            logging.info(f"Executing GET request to: {url}")
            response = requests.get(url, **kwargs)

            # Raise an exception for bad status codes (4xx or 5xx)
            response.raise_for_status()
            cleaned_data=self._normalize_response(response.json())
            # Attempt to parse and return the JSON response
            return cleaned_data

        except requests.exceptions.HTTPError as http_err:
            logging.info(f"HTTP error occurred: {http_err} - Response: {response.text}")
            raise
        except requests.exceptions.RequestException as req_err:
            logging.info(f"An ambiguous request error occurred: {req_err}")
            raise
        except ValueError as json_err: # requests.json() raises a ValueError subclass
            logging.info(f"JSON decode error: {json_err} - Response: {response.text}")
            raise


    def _normalize_response(self, raw_data: Any) -> List[Dict[str, Any]]:
        """
        Ensures the API response is a list of dictionaries, suitable for database insertion.
        This provides a basic transformation layer. For more complex JSON, this method may need enhancement.

        Args:
            raw_data (Any): The raw JSON response from _make_request.

        Returns:
            List[Dict[str, Any]]: A list of dictionaries.
        """
        cleaned_data=unpack_dataset(raw_data)
        if isinstance(cleaned_data, dict):
            # If the API returns a single JSON object, wrap it in a list.
            return [cleaned_data]
        elif isinstance(cleaned_data, list):
            # If it's already a list, ensure all elements are dicts (a light check).
            if all(isinstance(item, dict) for item in cleaned_data):
                return cleaned_data
            else:
                 raise TypeError("API response is a list but contains non-dictionary items.")
        else:
            raise TypeError(f"API response must be a JSON object or array, but got type {type(raw_data)}.")
